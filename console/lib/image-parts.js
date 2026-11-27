export const imageRequestLimit = 1536 * 1024;
const imageBytesLimit = 1024 * 1024;
const pixelLimit = 4_000_000;
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");

function pngSize(bytes) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(pngSignature) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString("latin1", 12, 16) !== "IHDR") return;
  let hasData = false;
  for (let start = 8; start + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(start);
    const type = bytes.toString("latin1", start + 4, start + 8);
    const end = start + 12 + length;
    if (end > bytes.length || ["acTL", "fcTL", "fdAT"].includes(type) ||
        (type === "IHDR" && start !== 8)) return;
    if (type === "IDAT" && length > 0) hasData = true;
    if (type === "IEND")
      return length === 0 && hasData && end === bytes.length
        ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] : undefined;
    start = end;
  }
}

function jpegSize(bytes) {
  if (bytes.length < 12 || bytes.readUInt16BE(0) !== 0xffd8 ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return;
  let frame;
  for (let start = 2; start + 4 <= bytes.length;) {
    if (bytes[start++] !== 0xff) return;
    while (bytes[start] === 0xff) start++;
    const mark = bytes[start++];
    if (start + 2 > bytes.length) return;
    const length = bytes.readUInt16BE(start);
    if (length < 2 || start + length > bytes.length) return;
    if (mark === 0xda) return frame && length >= 6 && start + length < bytes.length - 2 ? frame : undefined;
    if ([0xc0, 0xc1, 0xc2].includes(mark)) {
      if (frame || length < 8) return;
      frame = [bytes.readUInt16BE(start + 5), bytes.readUInt16BE(start + 3)];
    } else if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xcc].includes(mark)) {
      return;
    }
    start += length;
  }
}

const formats = new Map([["image/png", pngSize], ["image/jpeg", jpegSize]]);

export function readImagePart(part, images, invalid) {
  const image = part.image_url;
  if (!image || typeof image !== "object" || Array.isArray(image) ||
      Object.keys(part).some((key) => !["type", "image_url"].includes(key)) ||
      Object.keys(image).some((key) => !["url", "detail"].includes(key)) ||
      typeof image.url !== "string" || (image.detail !== undefined && image.detail !== "auto"))
    invalid("messages", "Invalid inline image part");

  const separator = image.url.indexOf(",");
  const match = /^data:(image\/(?:png|jpeg));base64$/.exec(image.url.slice(0, separator));
  if (!match || separator < 0) invalid("messages", "Use an inline PNG or JPEG base64 data URL");
  const base64 = image.url.slice(separator + 1);
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const decodedLength = base64.length / 4 * 3 - padding;
  if (++images.count > 4 || !Number.isInteger(decodedLength) || decodedLength <= 0 ||
      images.bytes + decodedLength > imageBytesLimit)
    invalid("messages", "Inline images exceed the count or decoded byte limit");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64))
    invalid("messages", "Invalid image base64");
  const bytes = Buffer.from(base64, "base64");
  if (bytes.toString("base64") !== base64) invalid("messages", "Invalid image base64");

  const [width, height] = formats.get(match[1])(bytes) ?? [];
  if (!width || !height) invalid("messages", "Image bytes do not match the declared format");
  if (width > 4096 || height > 4096 || images.pixels + width * height > pixelLimit)
    invalid("messages", "Inline images exceed the pixel limit");

  images.bytes += decodedLength;
  images.pixels += width * height;
  images.encoded += image.url.length;
  const tile = Math.max(1, Math.floor(Math.min(width, height) / 1.5));
  images.tokens += width <= 384 && height <= 384 ? 258
    : 258 * Math.ceil(width / tile) * Math.ceil(height / tile);
  // The supported upstream accepts the inline URL. Omit the default detail hint.
  return { type: "image_url", image_url: { url: image.url } };
}
