import { invoke } from "@tauri-apps/api/core";
import { triggerDiskSave } from "../engine/downloadEngine";
import { DownloadTask } from "../types/app";

type FilePathTask = DownloadTask & {
  fullPath?: string;
  directory?: string;
};

function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export function resolveCompletedTaskFilePath(task: FilePathTask | null | undefined): string {
  if (!task) return "";

  const fullPath = typeof task.fullPath === "string" ? task.fullPath.trim() : "";
  if (fullPath) return fullPath;

  const savePath = typeof task.savePath === "string" ? task.savePath.trim() : "";
  const directory = typeof task.directory === "string" ? task.directory.trim() : "";
  const rawName = typeof task.fileName === "string" ? task.fileName.trim() : "";
  const resolvedName =
    task.isHls && task.convertToMp4 && rawName
      ? rawName.replace(/\.ts$/i, ".mp4")
      : rawName;

  if (savePath) {
    if (/[\\/]$/.test(savePath) && resolvedName) {
      return `${savePath}${resolvedName}`;
    }
    return savePath;
  }

  if (directory && resolvedName) {
    const sep = directory.includes("\\") ? "\\" : "/";
    return `${directory.replace(/[\\/]+$/, "")}${sep}${resolvedName}`;
  }

  return "";
}

export async function openCompletedFile(task: DownloadTask): Promise<void> {
  const filePath = resolveCompletedTaskFilePath(task);

  if (isTauriRuntime()) {
    if (!filePath) {
      throw new Error("Missing saved file path.");
    }
    await invoke<void>("open_downloaded_file", { filePath });
    return;
  }

  if (typeof window !== "undefined" && window.fluxRealm?.openDownloadedFile && filePath) {
    const res = await window.fluxRealm.openDownloadedFile(filePath);
    if (res === false) {
      throw new Error(`Could not open file: ${filePath}`);
    }
    return;
  }

  triggerDiskSave(task);
}
