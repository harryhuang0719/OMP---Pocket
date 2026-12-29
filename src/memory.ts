// Service only. Never put a process handle or an OS record on the wire.
import { dlopen } from "bun:ffi";
import { closeSync, openSync, opendirSync, readFileSync, readSync } from "node:fs";
import { PROC_ROOT, procStamp } from "./mac-windows.ts";
import { HOST } from "./platform.ts";
import type { MemorySample } from "./resource-types.ts";

const MAX_PROCESSES = 256;
const MAX_THREADS = 512;
const mib = (bytes: number) => Math.ceil(bytes / 1048576);
const valid = (n: number) => Number.isSafeInteger(n) && n > 0;
const validPid = (pid: number) => valid(pid) && pid > 1 && pid <= 0x7fffffff;
// OMP marks every external command it starts for the agent. Its permanent
// helpers (Python kernel, eval worker, language server) do not carry the mark.
const commandTag = "OMP_BASH_SESSION=";

type Birth = number | string;
export type MemoryRoot = {
  sample: MemorySample & { runtimeMs?: number };
  // null: a link whose original identity could not be established. Only freshly
  // verified catalog entries, the service and its direct worker can omit this.
  birth?: Birth | null;
  parent?: number;
  since?: number;
};
type Reading = {
  rss?: number;
  footprint?: number;
  peak?: number;
  since?: number;
  children?: ArrayLike<number>;
  partial?: true;
};
type Budget = { threads: number };
export type Processes = {
  since: number; // When OMP itself started, in ms.
  children: ReadonlySet<number>;
  commands: number;
  alive(pid: number): boolean; // Any process, for those another one started.
};
type Meter = {
  kind: "footprint" | "rss";
  // Direct children, and which of them are commands OMP runs for the agent.
  children(pid: number): { pid: number; command: boolean }[] | undefined;
  birth(pid: number): Birth | undefined;
  since(pid: number): number; // Start time in ms, 0 if the system does not tell.
  // Without a budget, read only the worker's high-water mark, not its tree.
  read(pid: number, parent?: number, birth?: Birth, budget?: Budget): Reading | undefined;
};

function darwinMemory(): Meter | undefined {
  try {
    const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
      proc_pid_rusage: { args: ["i32", "i32", "ptr"], returns: "i32" },
      proc_pidinfo: { args: ["i32", "i32", "u64", "ptr", "i32"], returns: "i32" },
      proc_listchildpids: { args: ["i32", "ptr", "i32"], returns: "i32" },
      sysctl: { args: ["ptr", "u32", "ptr", "ptr", "ptr", "u64"], returns: "i32" },
    });
    // macOS SDK: sys/proc_info.h proc_bsdinfo, sys/resource.h rusage_info_v4.
    // Native-endian scratch buffers are consumed synchronously before reuse.
    const bsd = new Uint32Array(34);
    const times = new BigUint64Array(bsd.buffer, 120, 2);
    const usage = new BigUint64Array(37);
    const children = new Int32Array(MAX_PROCESSES + 1);
    const PROC_PIDTBSDINFO = 3,
      RUSAGE_INFO_V4 = 4;
    function identity(pid: number, parent?: number) {
      const size = symbols.proc_pidinfo(pid, PROC_PIDTBSDINFO, 0n, bsd, bsd.byteLength);
      // pbi_status (SZOMB), pbi_pid, pbi_ppid and pbi_start_tv{sec,usec}.
      if (size !== bsd.byteLength || bsd[1] === 5 || bsd[3] !== pid) return;
      if (parent !== undefined && bsd[4] !== parent) return;
      const us = Number(times[0]) * 1_000_000 + Number(times[1]);
      if (valid(us)) return us;
    }
    // sys/sysctl.h KERN_PROCARGS2: argc, executable, padding, arguments, environment.
    // macOS leaves the environment out for its own programs (/bin/sleep, perl).
    let block: Buffer | undefined;
    function programText(pid: number) {
      block ??= Buffer.alloc(1 << 20);
      const mib = Int32Array.of(1, 49, pid),
        size = BigUint64Array.of(BigInt(block.length));
      if (symbols.sysctl(mib, 3, block, size, null, 0n) !== 0 || Number(size[0]) < 8) return;
      const argc = block.readInt32LE(0);
      const parts = block.toString("utf8", 4, Number(size[0])).split("\0");
      const program = parts.shift()!;
      while (parts.length && !parts[0]) parts.shift();
      return { program, env: parts.slice(argc).filter(Boolean) };
    }
    return {
      kind: "footprint",
      birth: identity,
      since: (pid) => Math.floor((identity(pid) ?? 0) / 1000),
      children(pid) {
        const n = symbols.proc_listchildpids(pid, children, children.byteLength);
        if (n < 0 || n >= children.length) return;
        return [...children.subarray(0, n)].flatMap((child) => {
          if (!identity(child, pid)) return [];
          const leader = (bsd[0] & 0x20) !== 0; // PROC_FLAG_SLEADER
          const text = leader ? programText(child) : undefined;
          const command =
            !!text &&
            (text.env.length
              ? text.env.some((v) => v.startsWith(commandTag) && v.endsWith("@" + pid))
              : !/\/(?:clangd|sourcekit-lsp)$/.test(text.program));
          return [{ pid: child, command }];
        });
      },
      read(pid, parent, birth, budget) {
        const before = identity(pid, parent);
        if (!before || (birth !== undefined && before !== birth)) return;
        const result: Reading = { since: Math.floor(before / 1000) };
        if (symbols.proc_pid_rusage(pid, RUSAGE_INFO_V4, usage) === 0) {
          // ri_resident_size, ri_phys_footprint, ri_lifetime_max_phys_footprint.
          if (budget) {
            result.rss = Number(usage[8]);
            result.footprint = Number(usage[9]);
          } else result.peak = Number(usage[30]);
        }
        if (budget) {
          // libproc takes a byte capacity but returns a PID count.
          const n = symbols.proc_listchildpids(pid, children, children.byteLength);
          if (n >= 0 && n < children.length) result.children = children.subarray(0, n);
          else result.partial = true;
        }
        if (identity(pid, parent) === before) return result;
      },
    };
  } catch {
    // Restricted runtimes can deny native bindings. Do not invent measurements.
    return;
  }
}

export function linuxMemory(root: string = PROC_ROOT): Meter {
  const buffer = Buffer.alloc(8192);
  function bounded(path: string) {
    const fd = openSync(path, "r");
    try {
      let used = 0;
      while (used < buffer.length) {
        const n = readSync(fd, buffer, used, buffer.length - used, null);
        if (!n) return buffer.toString("utf8", 0, used);
        used += n;
      }
    } finally {
      closeSync(fd);
    }
  }
  function identity(pid: number) {
    const stamp = procStamp(pid, root);
    if (stamp && !/[ZXx]/.test(stamp.state)) return stamp.start;
  }
  // children is per spawning thread, not per process. Never walk all of /proc.
  function descendants(base: string, budget: Budget, ids: number[]) {
    if (!budget.threads) return false;
    try {
      const dir = opendirSync(base);
      try {
        for (let entry; (entry = dir.readSync()); ) {
          if (!budget.threads || !/^\d+$/.test(entry.name)) return false;
          budget.threads--;
          const text = bounded(`${base}/${entry.name}/children`);
          if (text === undefined) return false;
          if (!text) continue;
          for (const token of text.trim().split(/\s+/)) {
            if (ids.length === MAX_PROCESSES || !/^\d+$/.test(token)) return false;
            ids.push(Number(token));
          }
        }
        return true;
      } finally {
        dir.closeSync();
      }
    } catch {
      // A thread may exit between the directory read and opening children.
      return false;
    }
  }
  return {
    kind: "rss",
    birth: identity,
    since(pid) {
      try {
        // Field 22 counts clock ticks (100 a second) from the boot time. "stat" gives its second,
        // the uptime the rest.
        const second = Number(/^btime (\d+)$/m.exec(readFileSync(root + "/stat", "utf8"))?.[1]) * 1000;
        const up = parseFloat(readFileSync(root + "/uptime", "utf8")) * 1000;
        const boot = Math.min(Math.max(Date.now() - up, second), second + 999);
        const ticks = Number(identity(pid));
        return boot > 0 && ticks > 0 ? Math.round(boot) + ticks * 10 : 0;
      } catch {
        return 0;
      }
    },
    children(pid) {
      const ids: number[] = [];
      if (!descendants(`${root}/${pid}/task`, { threads: MAX_THREADS }, ids)) return;
      return ids.flatMap((child) => {
        if (!identity(child)) return [];
        try {
          const env = readFileSync(`${root}/${child}/environ`, "utf8").split("\0");
          return [
            { pid: child, command: env.some((v) => v.startsWith(commandTag) && v.endsWith("@" + pid)) },
          ];
        } catch {
          return [{ pid: child, command: true }]; // Runs with other rights, such as sudo.
        }
      });
    },
    read(pid, parent, birth, budget) {
      const before = identity(pid);
      if (!before || (birth !== undefined && birth !== before)) return;
      try {
        const status = bounded(`${root}/${pid}/status`);
        if (!status || Number(/^Tgid:\s+(\d+)$/m.exec(status)?.[1]) !== pid) return;
        if (parent !== undefined && Number(/^PPid:\s+(\d+)$/m.exec(status)?.[1]) !== parent) return;
        const result: Reading = {};
        if (budget) {
          result.rss = Number(/^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1]) * 1024;
          const ids: number[] = [];
          if (!descendants(`${root}/${pid}/task`, budget, ids)) result.partial = true;
          if (ids.length || !result.partial) result.children = ids;
        } else result.peak = Number(/^VmHWM:\s+(\d+) kB$/m.exec(status)?.[1]) * 1024;
        if (identity(pid) === before) return result;
      } catch {
        // Process disappeared or procfs access is restricted.
      }
    },
  };
}

const meter = HOST === "darwin" ? darwinMemory() : HOST === "linux" ? linuxMemory() : undefined;
export function processBirth(pid: number) {
  if (validPid(pid)) return meter?.birth(pid);
}
// The caller has checked that pid is still the OMP it means. `shared`: when OMP went online, by its
// own clock. Linux counts a start from the boot time, and that moves when the clock is set, as in
// WSL2 after the computer slept. A command that still runs must not look older than OMP then.
export function commandProcesses(pid: number, source = meter, shared = Infinity): Processes | undefined {
  const list = validPid(pid) ? source?.children(pid) : undefined;
  if (!list) return;
  return {
    since: Math.min(source!.since(pid), shared),
    children: new Set(list.map((p) => p.pid)),
    commands: list.filter((p) => p.command).length,
    alive: (p) => validPid(p) && !!source!.birth(p),
  };
}
export function sampleSpeechPeak(pid: number): { peakMB: number; peakKind: "footprint" | "rss" } | undefined {
  if (!meter || !validPid(pid)) return;
  const bytes = meter.read(pid, process.pid)?.peak;
  if (bytes && valid(bytes)) return { peakMB: mib(bytes), peakKind: meter.kind };
}

// Reserve every displayed root before visiting any child. This separates a
// workspace spawned by Pocket, the recognizer, and even nested linked sessions.
export function measureMemory(roots: ReadonlyMap<number, MemoryRoot>, at: number, source = meter) {
  const budget = { threads: MAX_THREADS };
  const queue: { pid: number; root: MemoryRoot; parent?: number }[] = [];
  for (const [pid, root] of roots) {
    if (!source || !validPid(pid) || root.birth === null || queue.length >= MAX_PROCESSES)
      root.sample.partial = true;
    else queue.push({ pid, root });
  }
  if (!source) return;
  const seen = new Set<number>();
  const totals = new Map<MemorySample, { rss: number; footprint: number }>();
  for (const { pid, root, parent } of queue) {
    const { sample } = root;
    const data = source.read(
      pid,
      parent ?? root.parent,
      parent ? undefined : (root.birth ?? undefined),
      budget,
    );
    if (!data) {
      sample.partial = true;
      continue;
    }
    const { rss = 0, footprint = 0, children } = data;
    if (data.partial || !valid(rss) || (source.kind === "footprint" && !valid(footprint)))
      sample.partial = true;
    if (!parent) {
      if (valid(rss)) sample.memoryMB = mib(rss);
      if (valid(footprint)) sample.footprintMB = mib(footprint);
      if (children) sample.children = 0;
      const since = data.since ?? root.since;
      if ("kind" in sample && since && since <= at) sample.runtimeMs = at - since;
    } else {
      sample.children = (sample.children ?? 0) + 1;
      let sum = totals.get(sample);
      if (!sum) totals.set(sample, (sum = { rss: 0, footprint: 0 }));
      if (valid(rss)) sum.rss += rss;
      if (valid(footprint)) sum.footprint += footprint;
    }
    if (!children) continue;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (roots.has(child) || seen.has(child)) continue;
      if (!validPid(child) || queue.length === MAX_PROCESSES) {
        sample.partial = true;
        break;
      }
      seen.add(child);
      queue.push({ pid: child, root, parent: pid });
    }
  }
  for (const { sample } of roots.values()) {
    if (sample.partial && sample.children === 0) delete sample.children;
  }
  for (const [sample, sum] of totals) {
    if (sum.rss) sample.childMemoryMB = mib(sum.rss);
    if (sum.footprint) sample.childFootprintMB = mib(sum.footprint);
  }
}
