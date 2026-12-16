import type { Db } from './db.js';
import { get } from './db.js';

export const maxPhotoBase64Length = 900_000;

type PhotoMime = 'image/jpeg' | 'image/png' | 'image/webp';

export type PhotoChange =
  | { kind: 'remove' }
  | { kind: 'keep' }
  | { kind: 'external'; url: string }
  | { kind: 'upload'; blob: Buffer; mime: PhotoMime };

export class PhotoInputError extends Error {}

const dataUrlPattern = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]*={0,2})$/i;

function matchesSignature(mime: PhotoMime, bytes: Buffer): boolean {
  if (mime === 'image/jpeg') return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'image/png') {
    return bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  return bytes.length > 12
    && bytes.subarray(0, 4).toString('latin1') === 'RIFF'
    && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
}

export function parsePhotoInput(value: string | null, allowKeep: boolean): PhotoChange {
  if (value === null) return { kind: 'remove' };

  if (value.startsWith('/api/meals/')) {
    if (!allowKeep) throw new PhotoInputError('A new recipe cannot reuse an existing photo.');
    return { kind: 'keep' };
  }

  if (/^https?:\/\//i.test(value)) {
    if (value.length > 2048) throw new PhotoInputError('Photo URL is too long.');
    try {
      new URL(value);
    } catch {
      throw new PhotoInputError('Photo must be an HTTP(S) URL or a supported image.');
    }
    return { kind: 'external', url: value };
  }

  const match = dataUrlPattern.exec(value);
  if (!match) throw new PhotoInputError('Photo must be an HTTP(S) URL or a supported image.');
  const base64 = match[2]!;
  if (base64.length === 0 || base64.length > maxPhotoBase64Length) {
    throw new PhotoInputError('Photo is too large. Choose a smaller image.');
  }
  const mime = match[1]!.toLowerCase() as PhotoMime;
  const blob = Buffer.from(base64, 'base64');
  if (!matchesSignature(mime, blob)) throw new PhotoInputError('Photo content does not match its image type.');
  return { kind: 'upload', blob, mime };
}

export interface PhotoColumns {
  photoUrl: string | null;
  hasPhoto: number;
  photoUpdatedAt: string | null;
}

/** Public photo URL: external link as-is, or a cache-busted API path for stored images. */
export function photoUrlFor(mealId: string, row: PhotoColumns): string | null {
  if (row.hasPhoto) {
    const version = row.photoUpdatedAt ? Date.parse(row.photoUpdatedAt) : 0;
    return `/api/meals/${mealId}/photo?v=${Number.isNaN(version) ? 0 : version}`;
  }
  return row.photoUrl;
}

export function loadMealPhoto(
  db: Db,
  mealId: string,
  householdId: string,
): { blob: Uint8Array; mime: string } | null {
  const row = get<{ blob: Uint8Array; mime: string }>(
    db,
    `SELECT photo_blob AS blob, photo_mime AS mime FROM meals
     WHERE id = ? AND household_id = ? AND photo_blob IS NOT NULL`,
    mealId,
    householdId,
  );
  return row ?? null;
}
