const maxEdge = 1280;
const maxSourceBytes = 15_000_000;
const maxBase64Characters = 900_000;
const jpegQualities = [0.82, 0.7, 0.55];

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((result) => result ? resolve(result) : reject(new Error('The photo could not be processed.')), 'image/jpeg', quality);
  });
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('The photo could not be read.'));
    reader.onerror = () => reject(new Error('The photo could not be read.'));
    reader.readAsDataURL(blob);
  });
}

/** Downscales an uploaded image to at most 1280px on its longest edge and encodes it as a JPEG data URL. */
export async function photoDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/') || file.size > maxSourceBytes) {
    throw new Error('Choose an image smaller than 15 MB.');
  }
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  if (!context) {
    bitmap.close();
    throw new Error('This browser could not process the photo.');
  }
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of jpegQualities) {
    const blob = await toJpeg(canvas, quality);
    if (Math.ceil(blob.size / 3) * 4 <= maxBase64Characters) return readAsDataUrl(blob);
  }
  throw new Error('The compressed photo is too large. Please choose another image.');
}
