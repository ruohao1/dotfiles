import { exec, spaces } from "herdr";

export function draftPosition(rows, draft) {
  const anchor = rows.findIndex(row => row.id === draft.anchor);
  return anchor < 0 ? rows.length : anchor + (draft.before ? 0 : 1);
}

async function appCommand(name, args) {
  try {
    const result = await exec("herdr-app", ["do", name, JSON.stringify(args)]);
    return JSON.parse(result.stdout) ?? {};
  } catch {
    return {};
  }
}

export async function writeDraft(draft, name) {
  const kind = draft.space ? "tab" : "space";
  const location = draft.space ? { space: draft.space } : { machine: draft.machine };
  // The CLI returns the new ID. The mod's run() only queues the command.
  const created = await appCommand(kind + ".new", { name, focus: false, ...location });
  if (created.error) return { error: created.error };
  const id = created[kind];
  if (typeof id !== "string") {
    return { uncertain: true, error: "Herdr did not confirm the write. Use :q! to close, then check the list before retrying." };
  }

  if (!draft.anchor) return { id };
  const all = spaces();
  const rows = draft.space ? all.find(space => space.id === draft.space)?.tabs ?? [] : all;
  const siblings = rows.filter(row => row.id !== id);
  const cursor = rows.findIndex(row => row.id === id);
  if (cursor < 0 || !siblings.some(row => row.id === draft.anchor)) {
    return { id, message: "Created. Herdr could not place it beside the original row." };
  }
  const to = draftPosition(siblings, draft);
  if (cursor === to) return { id };
  const moved = await appCommand(kind + ".move", { id, index: to + 1 });
  return moved.ok ? { id } : { id, message: moved.error || "Created. Herdr did not confirm the new position." };
}
