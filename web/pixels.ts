// Estimate the decoded size before assigning a local image to the DOM. Unusual
// or very large images remain available as verified original downloads.
export function boundedImage(header: Uint8Array) {
  const d = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const u16 = (i: number) => d.getUint16(i);
  const u32 = (i: number) => d.getUint32(i);
  const tag = (i: number) => String.fromCharCode(...header.subarray(i, i + 4));
  const ok = (w: number, h: number) => w > 0 && h > 0 && w <= 13000 && h <= 13000 && w * h <= 24000000;
  try {
    if (u32(0) === 0x89504e47 && tag(12) === "IHDR") return ok(u32(16), u32(20));
    if (tag(0).startsWith("GIF")) return ok(d.getUint16(6, true), d.getUint16(8, true));
    if (u16(0) === 0xffd8) {
      for (let i = 2; i + 9 < header.length; ) {
        if (header[i] !== 255) break;
        if (header[i + 1] === 255) {
          i++;
          continue;
        }
        const type = header[i + 1];
        if (type >= 192 && type <= 207 && ![196, 200, 204].includes(type)) return ok(u16(i + 7), u16(i + 5));
        if (type === 218 || type === 217) break;
        const n = u16(i + 2);
        if (n < 2) break;
        i += 2 + n;
      }
    }
    if (tag(8) === "WEBP") {
      if (tag(12) === "VP8X")
        return ok(1 + (d.getUint32(24, true) & 0xffffff), 1 + (d.getUint32(27, true) & 0xffffff));
      if (tag(12) === "VP8 ") return ok(d.getUint16(26, true) & 0x3fff, d.getUint16(28, true) & 0x3fff);
      if (tag(12) === "VP8L") {
        const bits = d.getUint32(21, true);
        return ok(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
      }
    }
    if (tag(4) === "ftyp") {
      let found = false;
      for (let i = 8; i + 16 <= header.length; i++) {
        if (header[i] !== 105 || tag(i) !== "ispe") continue;
        if (!ok(u32(i + 8), u32(i + 12))) return false;
        found = true;
      }
      return found;
    }
  } catch {}
  return false;
}
export async function canDecode(file: File) {
  if (file.size > 24 * 1024 * 1024) return false;
  return boundedImage(new Uint8Array(await file.slice(0, 512 * 1024).arrayBuffer()));
}
