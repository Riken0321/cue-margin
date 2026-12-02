const utf8 = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  }
  return value >>> 0;
});

function crc(data) {
  let value = 0xffffffff;
  for (const byte of data) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function fields(...values) {
  const bytes = new Uint8Array(values.reduce((length, [width]) => length + width, 0));
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const [width, value] of values) {
    if (width === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
    offset += width;
  }
  return bytes;
}

// Stored ZIP entries let browsers and Node use the same small, synchronous writer.
export function archiveParts(files) {
  if (files.length > 65535) throw new Error("条目过多，无法打包。");
  const body = [];
  const directory = [];
  let pointer = 0;
  let directorySize = 0;
  for (const [filename, contents] of files) {
    const name = utf8.encode(filename);
    const data = typeof contents === "string" ? utf8.encode(contents) : contents;
    if (name.length > 65535 || data.byteLength > 0xffffffff || pointer + data.byteLength + 30 + name.length > 0xffffffff) {
      throw new Error("文件太大，无法打包。");
    }
    const common = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 0x21],
      [4, crc(data)], [4, data.length], [4, data.length], [2, name.length], [2, 0]];
    const header = fields([4, 0x04034b50], ...common);
    const index = fields([4, 0x02014b50], [2, 20], ...common,
      [2, 0], [2, 0], [2, 0], [4, 0], [4, pointer]);
    body.push(header, name, data);
    directory.push(index, name);
    pointer += header.length + name.length + data.length;
    directorySize += index.length + name.length;
  }
  const footer = fields([4, 0x06054b50], [2, 0], [2, 0], [2, files.length],
    [2, files.length], [4, directorySize], [4, pointer], [2, 0]);
  return [...body, ...directory, footer];
}
