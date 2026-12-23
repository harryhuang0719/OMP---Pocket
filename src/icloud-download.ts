import { Fault, requireThat } from "./session.ts";
import { lstatSync, realpathSync, type BigIntStats } from "node:fs";
import { dirname } from "node:path";

// Only reached on a controller's explicit tap on a known placeholder. Use
// macOS Foundation through the installed system interpreter; no Finder UI,
// shell, external toolchain or user data interpolated into source or argv.
const downloadScript = String.raw`
ObjC.import("Foundation");
function run() {
 const raw=$.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
 const arg=JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(raw,$.NSUTF8StringEncoding)));
 const fm=$.NSFileManager.defaultManager, path=$(arg.path);
 // Foundation canonicalizes /private/var differently from realpath.
 // Compare the verified parent identity, not the spelling of its alias.
 const parent=fm.attributesOfItemAtPathError(path.stringByDeletingLastPathComponent,Ref());
 if (!parent || ObjC.unwrap(parent.objectForKey($.NSFileType))!=="NSFileTypeDirectory" ||
    ObjC.unwrap(parent.objectForKey($.NSFileSystemFileNumber).stringValue)!==arg.parentIno ||
    ObjC.unwrap(parent.objectForKey($.NSFileSystemNumber).stringValue)!==arg.parentDev) return "changed";
 const a=fm.attributesOfItemAtPathError(path,Ref());
 function value(k){return ObjC.unwrap(a.objectForKey(k).stringValue)}
 if(!a || ObjC.unwrap(a.objectForKey($.NSFileType))!=="NSFileTypeRegular" ||
    value($.NSFileSystemFileNumber)!==arg.ino || value($.NSFileSystemNumber)!==arg.dev ||
    value($.NSFileReferenceCount)!=="1" || value($.NSFileSize)!==arg.size) return "changed";
 const url=$.NSURL.fileURLWithPath(path);
 if(!fm.isUbiquitousItemAtURL(url))return "notCloud";
 const keys=$.NSArray.arrayWithObject($.NSURLUbiquitousItemDownloadingStatusKey);
 const props=url.resourceValuesForKeysError(keys,Ref());
 const status=ObjC.unwrap(props.objectForKey($.NSURLUbiquitousItemDownloadingStatusKey));
 if(status===ObjC.unwrap($.NSURLUbiquitousItemDownloadingStatusCurrent) ||
    status===ObjC.unwrap($.NSURLUbiquitousItemDownloadingStatusDownloaded))return "local";
 return fm.startDownloadingUbiquitousItemAtURLError(url,Ref())?"requested":"denied";
}
`;

export type Download = (path: string, stat: BigIntStats) => Promise<"requested" | "local">;
export const requestLocal: Download = async (path, stat) => {
  requireThat(process.platform === "darwin", 409, "intakeOff");
  const parent = lstatSync(dirname(path), { bigint: true });
  requireThat(parent.isDirectory() && realpathSync(path) === path, 409, "intakeChanged");
  const input = JSON.stringify({
    path,
    dev: String(stat.dev),
    ino: String(stat.ino),
    size: String(stat.size),
    parentDev: String(parent.dev),
    parentIno: String(parent.ino),
  });
  try {
    const proc = Bun.spawn(["/usr/bin/osascript", "-l", "JavaScript", "-e", downloadScript], {
      env: { HOME: process.env.HOME, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" },
      stdin: new Blob([input]),
      stdout: "pipe",
      stderr: "ignore",
      timeout: 5000,
    });
    const [status, out] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    const value = out.trim();
    if (status === 0 && value === "changed") throw new Fault(409, "intakeChanged");
    requireThat(status === 0 && (value === "local" || value === "requested"), 409, "intakeDownload");
    return value;
  } catch (e) {
    throw e instanceof Fault ? e : new Fault(409, "intakeDownload");
  }
};
