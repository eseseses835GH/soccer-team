// A camera snapshot → a small square photo for the round avatar (and the card, until he makes his own).
// All on the phone: the photo's orientation, the card's crop without a face (centre, a tall photo
// leans up), 384 px, WebP (JPEG where the browser can't write WebP), under ~45 KB.
import { cropBox } from '../card/crop';

export const SNAP_PX = 384;
const MAX_BYTES = 45_000;

const toBlob = (c: HTMLCanvasElement, type: string, q?: number) => new Promise<Blob | null>((r) => c.toBlob(r, type, q));

async function bitmap(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

export async function snapPhoto(file: Blob): Promise<Blob> {
  const bmp = await bitmap(file);
  const w = bmp.width;
  const h = bmp.height;
  if (!w || !h) throw new Error('not an image');
  const crop = cropBox(w, h, null);
  const out = Math.min(SNAP_PX, crop.size);
  const c = document.createElement('canvas');
  c.width = c.height = out;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, crop.x, crop.y, crop.size, crop.size, 0, 0, out, out);
  if ('close' in bmp) bmp.close();
  for (const q of [0.82, 0.7, 0.58]) {
    const webp = await toBlob(c, 'image/webp', q);
    const b = webp?.type === 'image/webp' ? webp : await toBlob(c, 'image/jpeg', q);
    if (b && (b.size <= MAX_BYTES || q === 0.58)) return b;
  }
  throw new Error('encode');
}
