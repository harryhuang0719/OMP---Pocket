// A made-up folder of Codex: the three stores Pocket reads. Of the tables it reads every column of
// Codex 0.180.0 is here, but only some of the indexes and none of the triggers and other tables.
// Nothing here knows the real one. Codex has its stores open in another process, and so has this:
// inside one process SQLite would share what it knows of the side files and prove nothing.
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const definitions = {
  "state_5.sqlite": `
    CREATE TABLE threads (
      id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, source TEXT NOT NULL, model_provider TEXT NOT NULL, cwd TEXT NOT NULL,
      title TEXT NOT NULL, sandbox_policy TEXT NOT NULL, approval_mode TEXT NOT NULL,
      tokens_used INTEGER NOT NULL DEFAULT 0, has_user_event INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0, archived_at INTEGER, git_sha TEXT, git_branch TEXT,
      git_origin_url TEXT, cli_version TEXT NOT NULL DEFAULT '', first_user_message TEXT NOT NULL DEFAULT '',
      agent_nickname TEXT, agent_role TEXT, memory_mode TEXT NOT NULL DEFAULT 'enabled', model TEXT,
      reasoning_effort TEXT, agent_path TEXT, created_at_ms INTEGER, updated_at_ms INTEGER,
      thread_source TEXT, preview TEXT NOT NULL DEFAULT '', recency_at INTEGER NOT NULL DEFAULT 0,
      recency_at_ms INTEGER NOT NULL DEFAULT 0, history_mode TEXT NOT NULL DEFAULT 'legacy', name TEXT,
      is_pinned INTEGER NOT NULL DEFAULT 0, thread_section_id TEXT, section_position INTEGER,
      section_entered_at_ms INTEGER, project_id TEXT, originator TEXT, daybreak_enabled BOOLEAN,
      creator_user_id TEXT, creator_account_id TEXT, attached_thread_parent_id TEXT);
    CREATE INDEX idx_threads_archived ON threads(archived);
    CREATE INDEX idx_threads_attached_parent ON threads(attached_thread_parent_id, archived)
      WHERE attached_thread_parent_id IS NOT NULL;
    CREATE INDEX idx_threads_interactive_updated_at_ms ON threads(archived, updated_at_ms DESC, id DESC)
      WHERE archived = 0 AND preview <> '' AND attached_thread_parent_id IS NULL
        AND source IN ('cli', 'vscode', '{"custom":"atlas"}', '{"custom":"chatgpt"}');
    CREATE INDEX idx_threads_source ON threads(source);
    CREATE INDEX idx_threads_updated_at_ms ON threads(updated_at_ms DESC, id DESC);
    CREATE TABLE thread_read_receipts (
      thread_id TEXT PRIMARY KEY NOT NULL, first_unread_turn TEXT, revision TEXT NOT NULL,
      last_published_turn TEXT);`,
  "thread_history_1.sqlite": `
    CREATE TABLE thread_turns (
      thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, rollout_ordinal INTEGER NOT NULL,
      status TEXT NOT NULL, error_json TEXT, started_at INTEGER, completed_at INTEGER, duration_ms INTEGER,
      first_user_item_id TEXT, final_agent_item_id TEXT, rollout_byte_offset INTEGER,
      rollout_end_ordinal INTEGER, rollout_end_byte_offset INTEGER, root_turn_id TEXT, client_turn_id TEXT,
      PRIMARY KEY (thread_id, turn_id));
    CREATE INDEX idx_thread_turns_end_page ON thread_turns(thread_id, rollout_end_ordinal, turn_id)
      WHERE rollout_end_ordinal IS NOT NULL;
    CREATE UNIQUE INDEX idx_thread_turns_page ON thread_turns(thread_id, rollout_ordinal);
    CREATE TABLE thread_items (
      thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, item_id TEXT NOT NULL,
      rollout_ordinal INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, item_json TEXT NOT NULL,
      item_type TEXT NOT NULL DEFAULT '', updated_at_ordinal INTEGER NOT NULL DEFAULT 0,
      started_at_ms INTEGER, completed_at_ms INTEGER,
      PRIMARY KEY (thread_id, turn_id, item_id));
    CREATE INDEX idx_thread_items_by_turn_page ON thread_items(thread_id, turn_id, rollout_ordinal);
    CREATE INDEX idx_thread_items_by_turn_updated_page
      ON thread_items(thread_id, turn_id, updated_at_ordinal);
    CREATE UNIQUE INDEX idx_thread_items_page ON thread_items(thread_id, rollout_ordinal);
    CREATE INDEX idx_thread_items_updated_page ON thread_items(thread_id, updated_at_ordinal);
    CREATE INDEX idx_thread_items_user_messages ON thread_items(thread_id, rollout_ordinal)
      WHERE item_type = 'userMessage';`,
  "queue_1.sqlite": `
    CREATE TABLE queued_items (
      id TEXT PRIMARY KEY NOT NULL, thread_id TEXT NOT NULL, payload_json TEXT NOT NULL,
      queue_order INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
    CREATE UNIQUE INDEX queued_items_thread_order_idx ON queued_items(thread_id, queue_order);`,
};
export type Store = keyof typeof definitions;
export const stores = Object.keys(definitions) as Store[];
const sides = ["-wal", "-shm"];

// In every column that must stay in the stores, so that any list can be searched for it.
export const hidden = "not-for-any-list";

// The other process: it has the three stores open until it is told to stop or this one is gone.
// With the name of a store it has only that one, and its first change to it is all it does.
if (import.meta.main) {
  const [home, ready, first] = process.argv.slice(2);
  const open = (first ? [first] : stores).map((store) => {
    const db = new Database(join(home, store));
    db.query("select count(*) from sqlite_master").get();
    return db;
  });
  const stop = () => {
    for (const db of open) db.close();
    rmSync(ready, { force: true });
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  writeFileSync(ready, "");
  await Bun.stdin.text();
  if (first) open[0].run("pragma user_version = 1");
  // Whoever let it begin kills it.
  else stop();
}

const until = (done: () => boolean, what: string) => {
  for (let n = 0; !done(); n++) {
    if (n > 2000) throw Error(what);
    Bun.sleepSync(5);
  }
};

// Names, rights, sizes, times and digests of everything in a folder, and the time of the folder itself:
// a file that came and went leaves its mark there. The second time is the one nobody can set: it
// also tells when only the rights were changed.
export function snapshot(folder: string) {
  const line = (path: string, name: string) => {
    const s = statSync(path, { bigint: true });
    const digest = s.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : "folder";
    const size = s.isFile() ? s.size : "-";
    return [name, s.mode.toString(8), size, s.mtimeNs, s.ctimeNs, digest].join(" ");
  };
  const names = readdirSync(folder, { recursive: true }).map(String).sort();
  return [line(folder, "."), ...names.map((name) => line(join(folder, name), name))].join("\n");
}

export type CodexHome = ReturnType<typeof makeCodexHome>;

// `dir` is an empty folder of the test. `live`: another process has the stores open, and what is
// written from then on is only in the `-wal` files. Otherwise no side files are left after a change.
// `now` is the time the rows are dated from.
export function makeCodexHome(
  dir: string,
  { live = false, name = ".codex", now = Date.now() }: { live?: boolean; name?: string; now?: number } = {},
) {
  const home = join(dir, name),
    ready = join(dir, "writer-ready");
  mkdirSync(home, { mode: 0o700 });
  let writer: ReturnType<typeof Bun.spawn> | undefined,
    order = 0;

  const run = (store: Store, sql: string, ...values: SQLQueryBindings[]) => {
    const file = join(home, store),
      db = new Database(file);
    try {
      db.run(sql, values);
      if (!writer) db.run("pragma wal_checkpoint(truncate)");
    } finally {
      db.close();
    }
    // The SQLite of macOS leaves them behind, empty. The one inside Codex does not.
    if (!writer) for (const side of sides) rmSync(file + side, { force: true });
  };
  const insert = (store: Store, table: string, row: Record<string, SQLQueryBindings>) =>
    run(
      store,
      `insert into ${table} (${Object.keys(row)}) values (${Object.keys(row).map(() => "?")})`,
      ...Object.values(row),
    );

  for (const store of stores) {
    const db = new Database(join(home, store));
    db.run("pragma journal_mode = wal");
    db.run(definitions[store]);
    db.close();
    chmodSync(join(home, store), 0o644);
    run(store, "pragma user_version = 0");
  }

  const made = {
    home,
    run,
    // A session in a terminal. Every text beside its name is one that no list may show.
    thread(
      o: {
        id?: string;
        name?: string | null;
        source?: string;
        originator?: string | null;
        parent?: string | null;
        archived?: boolean;
        updated?: number;
      } = {},
    ) {
      const id = o.id ?? randomUUID(),
        updated = o.updated ?? now;
      insert("state_5.sqlite", "threads", {
        id,
        rollout_path: `/Users/alex/${hidden}/sessions/${id}.jsonl`,
        created_at: Math.floor(updated / 1000) - 60,
        updated_at: Math.floor(updated / 1000),
        created_at_ms: updated - 60_000,
        updated_at_ms: updated,
        source: o.source ?? "vscode",
        model_provider: "openai",
        cwd: `/Users/alex/${hidden}`,
        title: `${hidden} title`,
        sandbox_policy: "{}",
        approval_mode: "never",
        archived: o.archived ? 1 : 0,
        git_sha: hidden,
        git_branch: hidden,
        git_origin_url: `https://example.com/${hidden}.git`,
        first_user_message: `${hidden} first message`,
        preview: `${hidden} preview`,
        name: o.name === undefined ? "账本对账" : o.name,
        originator: o.originator === undefined ? "codex-tui" : o.originator,
        attached_thread_parent_id: o.parent ?? null,
      });
      return id;
    },
    // A turn that began. `asked`: what the owner wrote; null: nobody wrote anything.
    turn(
      thread: string,
      o: { id?: string; asked?: string | null; status?: string; at?: number; json?: string } = {},
    ) {
      const id = o.id ?? randomUUID(),
        at = o.at ?? now,
        user = o.asked === null ? null : randomUUID();
      insert("thread_history_1.sqlite", "thread_turns", {
        thread_id: thread,
        turn_id: id,
        rollout_ordinal: ++order,
        status: o.status ?? "inProgress",
        started_at: Math.floor(at / 1000),
        first_user_item_id: user,
      });
      if (user)
        made.item(
          thread,
          id,
          user,
          "userMessage",
          o.json ?? {
            type: "userMessage",
            id: user,
            clientId: null,
            content: [{ type: "text", text: o.asked ?? `${hidden} prompt`, text_elements: [] }],
          },
        );
      return id;
    },
    item(thread: string, turn: string, id: string, type: string, json: unknown) {
      insert("thread_history_1.sqlite", "thread_items", {
        thread_id: thread,
        turn_id: turn,
        item_id: id,
        rollout_ordinal: ++order,
        created_at_ms: now,
        item_type: type,
        item_json: typeof json === "string" ? json : JSON.stringify(json),
      });
    },
    // How the turn ended. Without a text it has no final reply. `json`: the row as Codex would never write it.
    reply(
      thread: string,
      turn: string,
      text: string | null,
      o: { at?: number | null; status?: string; json?: string } = {},
    ) {
      const item = text === null && !o.json ? null : randomUUID(),
        at = o.at === undefined ? now : o.at;
      if (item)
        made.item(
          thread,
          turn,
          item,
          "agentMessage",
          o.json ?? { type: "agentMessage", id: item, text, phase: "final_answer", questions: null },
        );
      run(
        "thread_history_1.sqlite",
        "update thread_turns set status = ?, completed_at = ?, final_agent_item_id = ? where thread_id = ? and turn_id = ?",
        o.status ?? "completed",
        at === null ? null : Math.floor(at / 1000),
        item,
        thread,
        turn,
      );
    },
    // The three together: a session whose latest turn has ended.
    ended(
      text: string | null,
      o: {
        name?: string | null;
        asked?: string | null;
        at?: number;
        status?: string;
        json?: string;
      } = {},
    ) {
      const at = o.at ?? now - 60_000,
        thread = made.thread({ name: o.name, updated: at }),
        turn = made.turn(thread, { asked: o.asked, at: at - 60_000 });
      made.reply(thread, turn, text, { at, status: o.status, json: o.json });
      return { thread, turn };
    },
    // `unread` null: read; "": marked unread by hand; else the first turn that was not read.
    receipt(thread: string, published: string | null, unread: string | null = null) {
      run(
        "state_5.sqlite",
        "insert or replace into thread_read_receipts (thread_id, first_unread_turn, revision, last_published_turn) values (?, ?, ?, ?)",
        thread,
        unread,
        randomUUID(),
        published,
      );
    },
    queue(thread: string) {
      const id = randomUUID();
      insert("queue_1.sqlite", "queued_items", {
        id,
        thread_id: thread,
        payload_json: JSON.stringify({ text: `${hidden} queued` }),
        queue_order: ++order,
        created_at_ms: now,
        updated_at_ms: now,
      });
      return id;
    },
    taken(thread: string) {
      run("queue_1.sqlite", "delete from queued_items where thread_id = ?", thread);
    },
    snapshot: () => snapshot(home),
    // Another folder with the files as they are while the writer has them open: as if it had been killed.
    killed(name = "killed") {
      const copy = join(dir, name);
      mkdirSync(copy, { mode: 0o700 });
      for (const file of readdirSync(home)) copyFileSync(join(home, file), join(copy, file));
      return copy;
    },
    // A real kill at the worst moment, for a folder that nobody has open: SQLite has written the
    // header of a new `-wal` and not yet the change. How long the `-wal` was tells whether the kill
    // came in time: 32 bytes. On a Mac nearly every one does.
    async cut(store: Store) {
      const begun = join(dir, "cut-ready"),
        wal = join(home, store + "-wal");
      const one = Bun.spawn([process.execPath, "--no-env-file", import.meta.path, home, begun, store], {
        stdin: "pipe",
        stdout: "ignore",
        stderr: "inherit",
      });
      until(() => existsSync(begun), "the writer does not start");
      await one.stdin.end();
      // Not one millisecond of sleep: the change follows within less. On a busy computer the writer may
      // not have made the file yet.
      for (const from = performance.now(); !statSync(wal, { throwIfNoEntry: false })?.size; )
        if (performance.now() - from > 5000) throw Error("the writer writes nothing");
      one.kill("SIGKILL");
      await one.exited;
      rmSync(begun);
      return statSync(wal).size;
    },
    // What `./omp-pocket codex on` and `codex send on` leave in the configuration folder of Pocket.
    on(config: string, send = false) {
      writeFileSync(join(config, "codex.json"), JSON.stringify({ home }), { mode: 0o600 });
      if (send) writeFileSync(join(config, "codex-send.enabled"), "", { mode: 0o600 });
    },
    close() {
      if (!writer) return;
      writer.kill("SIGTERM");
      writer = undefined;
      until(() => !existsSync(ready), "the writer does not stop");
    },
  };
  if (live) {
    writer = Bun.spawn([process.execPath, "--no-env-file", import.meta.path, home, ready], {
      stdin: "pipe",
      stdout: "ignore",
      stderr: "inherit",
    });
    until(() => existsSync(ready), "the writer does not start");
  }
  return made;
}
