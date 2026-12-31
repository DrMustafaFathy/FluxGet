use axum::{
    body::Body,
    extract::{
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
        DefaultBodyLimit, Query, State,
    },
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, Request, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

use crate::downloader::{run_ytdlp_extract, run_ytdlp_extract_with_auth};
use crate::state::{
    constant_time_eq, enqueue_incoming_download, import_browser_local_file,
    validate_and_prepare_incoming_download, AppState,
};

pub const BRIDGE_PORT_START: u16 = 45820;
pub const BRIDGE_PORT_END: u16 = 45829;
const MAX_BRIDGE_BODY_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone)]
struct BridgeCtx {
    app: AppHandle,
    state: Arc<AppState>,
}

#[derive(Deserialize)]
struct ExtractQuery {
    url: Option<String>,
}

#[derive(Deserialize)]
struct ExtractPostBody {
    url: String,
    cookies: Option<String>,
    referer: Option<String>,
}

fn is_allowed_bridge_origin(origin: &str) -> bool {
    let o = origin.trim().to_ascii_lowercase();
    if o.starts_with("chrome-extension://")
        || o.starts_with("moz-extension://")
        || o.starts_with("ms-browser-extension://")
        || o.starts_with("safari-web-extension://")
        || o.starts_with("http://127.0.0.1")
        || o.starts_with("https://127.0.0.1")
        || o.starts_with("http://localhost")
        || o.starts_with("https://localhost")
        || o == "tauri://localhost"
        || o == "http://tauri.localhost"
        || o == "https://tauri.localhost"
    {
        return true;
    }
    false
}

fn apply_cors_pna_headers(headers: &mut HeaderMap, req_origin: Option<&str>) {
    if let Some(origin) = req_origin {
        if is_allowed_bridge_origin(origin) {
            if let Ok(val) = HeaderValue::from_str(origin.trim()) {
                headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, val);
                headers.insert(header::VARY, HeaderValue::from_static("Origin"));
            }
        }
    }
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Content-Type, X-FluxGet-Token, X-FluxGet-Browser, Authorization"),
    );
    headers.insert(
        HeaderName::from_static("access-control-allow-private-network"),
        HeaderValue::from_static("true"),
    );
    headers.insert(
        header::ACCESS_CONTROL_MAX_AGE,
        HeaderValue::from_static("600"),
    );
}

fn bridge_host_allowed(host: &str) -> bool {
    let h = host.trim().to_ascii_lowercase();
    if h == "127.0.0.1" || h == "localhost" {
        return true;
    }
    let port_str = h
        .strip_prefix("127.0.0.1:")
        .or_else(|| h.strip_prefix("localhost:"));
    if let Some(ps) = port_str {
        if let Ok(port) = ps.parse::<u16>() {
            return (BRIDGE_PORT_START..=BRIDGE_PORT_END).contains(&port);
        }
    }
    false
}

fn extract_query_param(query: Option<&str>, target_key: &str) -> Option<String> {
    let raw_q = query?;
    for (k, v) in url::form_urlencoded::parse(raw_q.as_bytes()) {
        if k == target_key {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn extract_presented_token(headers: &HeaderMap, query: Option<&str>) -> Option<String> {
    if let Some(tok) = headers
        .get("x-fluxget-token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(tok.to_string());
    }
    if let Some(auth_val) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some((scheme, tok)) = auth_val.trim().split_once(char::is_whitespace) {
            if scheme.eq_ignore_ascii_case("Bearer") {
                let trimmed = tok.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
    }
    extract_query_param(query, "token")
}

fn extract_browser_id(headers: &HeaderMap) -> Option<String> {
    headers
        .get("x-fluxget-browser")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
}

async fn cors_pna_middleware(req: Request<Body>, next: Next) -> Response {
    let req_origin = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    if req.method() == Method::OPTIONS {
        if let Some(ref origin) = req_origin {
            if !is_allowed_bridge_origin(origin) {
                return StatusCode::FORBIDDEN.into_response();
            }
        }
        let mut resp = StatusCode::NO_CONTENT.into_response();
        apply_cors_pna_headers(resp.headers_mut(), req_origin.as_deref());
        return resp;
    }
    let mut resp = next.run(req).await;
    apply_cors_pna_headers(resp.headers_mut(), req_origin.as_deref());
    resp
}

async fn host_guard_middleware(req: Request<Body>, next: Next) -> Response {
    let host_ok = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(bridge_host_allowed)
        .unwrap_or(false);
    if !host_ok {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "error": "forbidden_host" })),
        )
            .into_response();
    }
    next.run(req).await
}

async fn bridge_auth_middleware(
    State(ctx): State<BridgeCtx>,
    req: Request<Body>,
    next: Next,
) -> Response {
    if req.uri().path() == "/hello" && req.method() == Method::GET {
        if let Some(origin) = req.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
            if !is_allowed_bridge_origin(origin) {
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "ok": false, "app": "FluxGet", "error": "forbidden_origin" })),
                )
                    .into_response();
            }
        }
        return next.run(req).await;
    }

    let expected = ctx.state.get_bridge_token();
    let presented = extract_presented_token(req.headers(), req.uri().query());
    let authorized = presented
        .as_deref()
        .map(|tok| !expected.is_empty() && constant_time_eq(tok.as_bytes(), expected.as_bytes()))
        .unwrap_or(false);

    if !authorized {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "ok": false, "app": "FluxGet", "error": "invalid_token" })),
        )
            .into_response();
    }

    next.run(req).await
}

async fn bridge_hello(State(ctx): State<BridgeCtx>) -> (StatusCode, Json<Value>) {
    let token = ctx.state.get_bridge_token();
    if token.is_empty() {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "ok": false, "app": "FluxGet", "error": "bridge_unavailable" })),
        );
    }
    let port = ctx.state.bridge_port.load(Ordering::Relaxed);
    let active_port = if port > 0 { port } else { BRIDGE_PORT_START };
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "app": "FluxGet",
            "port": active_port,
            "token": token,
        })),
    )
}

async fn bridge_status(State(ctx): State<BridgeCtx>, headers: HeaderMap) -> Json<Value> {
    let browser_id = extract_browser_id(&headers);
    ctx.state
        .mark_extension_seen_from(&ctx.app, browser_id.as_deref());
    let b = ctx
        .state
        .bridge_state
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let port = ctx.state.bridge_port.load(Ordering::Relaxed);
    Json(json!({
        "ok": true,
        "app": "FluxGet",
        "port": if port > 0 { port } else { BRIDGE_PORT_START },
        "connected": true,
        "interceptionPaused": b.interception_paused,
        "excludedDomains": b.excluded_domains,
        "excludedExtensions": b.excluded_extensions,
        "autoCaptureTorrentLinks": b.auto_capture_torrent_links,
        "videoButtonStyle": b.video_button_style,
        "watermarkCorner": b.watermark_corner,
        "videoTabTheme": b.video_tab_theme,
        "videoOverlayShape": b.video_overlay_shape,
        "desktopTheme": b.desktop_theme,
    }))
}

async fn bridge_post_download(
    State(ctx): State<BridgeCtx>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let browser_id = extract_browser_id(&headers);
    ctx.state
        .mark_extension_seen_from(&ctx.app, browser_id.as_deref());
    match validate_and_prepare_incoming_download(&ctx.state, payload) {
        Ok((id, prepared)) => {
            let app = ctx.app.clone();
            let state = ctx.state.clone();
            tokio::spawn(async move {
                enqueue_incoming_download(&app, &state, prepared);
            });
            (
                StatusCode::OK,
                Json(json!({ "ok": true, "queued": true, "id": id })),
            )
        }
        Err((status_code, err)) => {
            let status = StatusCode::from_u16(status_code).unwrap_or(StatusCode::BAD_REQUEST);
            (status, Json(json!({ "ok": false, "error": err })))
        }
    }
}

async fn bridge_post_local_import(
    State(ctx): State<BridgeCtx>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let browser_id = extract_browser_id(&headers);
    ctx.state
        .mark_extension_seen_from(&ctx.app, browser_id.as_deref());
    let app = ctx.app.clone();
    let state = ctx.state.clone();
    let res = tokio::task::spawn_blocking(move || {
        import_browser_local_file(&app, &state, payload)
    })
    .await;

    match res {
        Ok(Ok(prepared)) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "completed": true,
                "id": prepared.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                "savePath": prepared.get("savePath").and_then(|v| v.as_str()).unwrap_or(""),
                "filename": prepared.get("filename").and_then(|v| v.as_str()).unwrap_or(""),
                "category": prepared.get("category").and_then(|v| v.as_str()).unwrap_or("Other"),
            })),
        ),
        Ok(Err((status_code, err))) => {
            let status = StatusCode::from_u16(status_code).unwrap_or(StatusCode::BAD_REQUEST);
            (status, Json(json!({ "ok": false, "error": err })))
        }
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": err.to_string() })),
        ),
    }
}

async fn bridge_extract(
    State(ctx): State<BridgeCtx>,
    headers: HeaderMap,
    Query(q): Query<ExtractQuery>,
) -> Json<Value> {
    let browser_id = extract_browser_id(&headers);
    ctx.state
        .mark_extension_seen_from(&ctx.app, browser_id.as_deref());
    let target = q.url.unwrap_or_default();
    if crate::blocklist::is_blocked_adult_url(&target, None) {
        return Json(json!({ "ok": false, "error": crate::blocklist::BLOCKED_ADULT_ERROR }));
    }
    let app = ctx.app.clone();
    let state = ctx.state.clone();
    let task = tauri::async_runtime::spawn(async move {
        let _permit = state
            .ytdlp_semaphore
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| "Extractor semaphore closed".to_string())?;
        run_ytdlp_extract(&app, &state, &target).await
    });
    match task.await {
        Ok(Ok(mut info)) => {
            if let Some(obj) = info.as_object_mut() {
                obj.insert("ok".into(), json!(true));
            }
            Json(info)
        }
        Ok(Err(err)) => Json(json!({ "ok": false, "error": err })),
        Err(e) => Json(json!({ "ok": false, "error": e.to_string() })),
    }
}

async fn bridge_extract_post(
    State(ctx): State<BridgeCtx>,
    headers: HeaderMap,
    Json(body): Json<ExtractPostBody>,
) -> Json<Value> {
    let browser_id = extract_browser_id(&headers);
    ctx.state
        .mark_extension_seen_from(&ctx.app, browser_id.as_deref());
    if crate::blocklist::is_blocked_adult_url(&body.url, body.referer.as_deref()) {
        return Json(json!({ "ok": false, "error": crate::blocklist::BLOCKED_ADULT_ERROR }));
    }
    let app = ctx.app.clone();
    let state = ctx.state.clone();
    let task = tauri::async_runtime::spawn(async move {
        let _permit = state
            .ytdlp_semaphore
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| "Extractor semaphore closed".to_string())?;
        run_ytdlp_extract_with_auth(
            &app,
            &state,
            &body.url,
            body.cookies.as_deref(),
            body.referer.as_deref(),
        )
        .await
    });
    match task.await {
        Ok(Ok(mut info)) => {
            if let Some(obj) = info.as_object_mut() {
                obj.insert("ok".into(), json!(true));
            }
            Json(info)
        }
        Ok(Err(err)) => Json(json!({ "ok": false, "error": err })),
        Err(e) => Json(json!({ "ok": false, "error": e.to_string() })),
    }
}

async fn bridge_prefetch(
    State(ctx): State<BridgeCtx>,
    Query(q): Query<ExtractQuery>,
) -> Json<Value> {
    let target = q.url.unwrap_or_default();
    if target.is_empty() {
        return Json(json!({ "ok": false }));
    }
    if crate::blocklist::is_blocked_adult_url(&target, None) {
        return Json(json!({ "ok": false, "error": crate::blocklist::BLOCKED_ADULT_ERROR }));
    }
    let app = ctx.app.clone();
    let state = ctx.state.clone();
    tauri::async_runtime::spawn(async move {
        if let Ok(_permit) = state.ytdlp_semaphore.clone().acquire_owned().await {
            let _ = run_ytdlp_extract(&app, &state, &target).await;
        }
    });
    Json(json!({ "ok": true }))
}

#[derive(Deserialize, Default)]
struct WsQuery {
    browser: Option<String>,
}

async fn bridge_ws_upgrade(
    ws: WebSocketUpgrade,
    State(ctx): State<BridgeCtx>,
    headers: HeaderMap,
    Query(q): Query<WsQuery>,
) -> Response {
    let browser_id = extract_browser_id(&headers).or_else(|| {
        q.browser
            .map(|b| b.trim().to_ascii_lowercase())
            .filter(|b| !b.is_empty())
    });
    ws.on_upgrade(move |socket| handle_ws_socket(socket, ctx, browser_id))
}

async fn handle_ws_socket(mut socket: WebSocket, ctx: BridgeCtx, browser_id: Option<String>) {
    ctx.state
        .mark_extension_seen_from(&ctx.app, browser_id.as_deref());
    let port = ctx.state.bridge_port.load(Ordering::Relaxed);
    let active_port = if port > 0 { port } else { BRIDGE_PORT_START };
    let hello_frame = json!({
        "type": "hello",
        "ok": true,
        "app": "FluxGet",
        "port": active_port,
    });
    if socket
        .send(Message::Text(hello_frame.to_string()))
        .await
        .is_err()
    {
        return;
    }

    while let Some(Ok(msg)) = socket.recv().await {
        ctx.state
            .mark_extension_seen_from(&ctx.app, browser_id.as_deref());
        match msg {
            Message::Text(txt) => {
                if txt.len() > MAX_BRIDGE_BODY_BYTES {
                    let _ = socket
                        .send(Message::Text(
                            json!({ "ok": false, "error": "Payload too large" }).to_string(),
                        ))
                        .await;
                    continue;
                }
                let parsed = serde_json::from_str::<Value>(&txt);
                let reply = match parsed {
                    Ok(v) if v.get("type").and_then(|t| t.as_str()) == Some("ping") => {
                        json!({ "type": "pong", "ok": true, "port": active_port })
                    }
                    Ok(payload) => match validate_and_prepare_incoming_download(&ctx.state, payload) {
                        Ok((id, prepared)) => {
                            let app = ctx.app.clone();
                            let state = ctx.state.clone();
                            tokio::spawn(async move {
                                enqueue_incoming_download(&app, &state, prepared);
                            });
                            json!({ "ok": true, "queued": true, "id": id })
                        }
                        Err((_, err)) => json!({ "ok": false, "error": err }),
                    },
                    Err(_) => json!({ "ok": false, "error": "Invalid JSON payload" }),
                };
                if socket.send(Message::Text(reply.to_string())).await.is_err() {
                    break;
                }
            }
            Message::Close(_) => {
                let _ = socket
                    .send(Message::Close(Some(CloseFrame {
                        code: 1000,
                        reason: "Closing".into(),
                    })))
                    .await;
                break;
            }
            _ => {}
        }
    }
}

async fn bridge_fallback() -> (StatusCode, Json<Value>) {
    (
        StatusCode::NOT_FOUND,
        Json(json!({ "ok": false, "error": "not_found" })),
    )
}

pub fn spawn_local_bridge(app: AppHandle, state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        let ctx = BridgeCtx {
            app: app.clone(),
            state: state.clone(),
        };

        let router = Router::new()
            .route("/hello", get(bridge_hello))
            .route("/status", get(bridge_status))
            .route("/extract", get(bridge_extract).post(bridge_extract_post))
            .route("/prefetch", get(bridge_prefetch))
            .route("/download", post(bridge_post_download).get(bridge_ws_upgrade))
            .route("/local-import", post(bridge_post_local_import))
            .route("/ws", get(bridge_ws_upgrade))
            .fallback(bridge_fallback)
            .layer(DefaultBodyLimit::max(MAX_BRIDGE_BODY_BYTES))
            .layer(middleware::from_fn_with_state(
                ctx.clone(),
                bridge_auth_middleware,
            ))
            .layer(middleware::from_fn(host_guard_middleware))
            .layer(middleware::from_fn(cors_pna_middleware))
            .with_state(ctx);

        let mut bound_listener: Option<(u16, tokio::net::TcpListener)> = None;
        for port in BRIDGE_PORT_START..=BRIDGE_PORT_END {
            if let Ok(listener) = tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
                bound_listener = Some((port, listener));
                break;
            }
        }

        match bound_listener {
            Some((port, listener)) => {
                state.bridge_port.store(port, Ordering::Relaxed);
                state.local_port_10007_active.store(true, Ordering::Relaxed);
                let _ = app.emit(
                    "bridge:status",
                    json!({
                        "localPort10007Active": true,
                        "bridgePort": port,
                    }),
                );
                let _ = axum::serve(listener, router).await;
                state.local_port_10007_active.store(false, Ordering::Relaxed);
                state.bridge_port.store(0, Ordering::Relaxed);
                let _ = app.emit(
                    "bridge:status",
                    json!({
                        "localPort10007Active": false,
                        "bridgePort": BRIDGE_PORT_START,
                    }),
                );
            }
            None => {
                state.bridge_port.store(0, Ordering::Relaxed);
                state.local_port_10007_active.store(false, Ordering::Relaxed);
                let _ = app.emit(
                    "bridge:status",
                    json!({
                        "localPort10007Active": false,
                        "bridgePort": BRIDGE_PORT_START,
                    }),
                );
            }
        }
    });
}
