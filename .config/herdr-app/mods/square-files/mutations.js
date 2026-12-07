import { exec } from "herdr";

async function fileCommand(command, args, on) {
  const result = await exec(command, args, { on });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "File operation failed");
  return result.stdout;
}

export async function fileIdentity(path, on) {
  const output = await fileCommand("gio", ["info", "--nofollow-symlinks", "--attributes=id::file", "--", path], on);
  const id = output.trimEnd().split("\n").at(-1)?.match(/^\s*id::file: (.+)$/)?.[1];
  if (!id) throw new Error("Cannot identify the selected entry");
  return id;
}

export async function applyEdit(edit, on) {
  if (edit.source) {
    if (await fileIdentity(edit.source, on) !== edit.identity) {
      throw new Error(`${edit.from} changed on disk. Discard its draft and stage it again.`);
    }
    if (edit.kind === "trash") return fileCommand("gio", ["trash", "--", edit.source], on);
    return fileCommand("gio", ["rename", "--", edit.source, edit.name], on);
  }
  if (edit.dir) return fileCommand("gio", ["mkdir", "--", edit.target], on);
  return fileCommand("sh", ["-c", 'exec gio save --create -- "$1" </dev/null', "files", edit.target], on);
}
