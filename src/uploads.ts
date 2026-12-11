import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Limite de cada foto enviada. A tela reduz a imagem antes de enviar, então o normal fica bem abaixo disso. */
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

const TYPES: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const NAME = /^[a-f0-9]{32}\.(jpg|png|webp)$/;

/** Reconhece a imagem pelos primeiros bytes, não pelo que o navegador declarou. SVG e outros formatos ficam de fora. */
function extensionOf(data: Buffer): string | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg';
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

export const isImageName = (file: unknown): file is string => typeof file === 'string' && NAME.test(file);
export const imageType = (file: string) => TYPES[file.slice(file.lastIndexOf('.') + 1)];

const folder = (dir: string, accountId: number) => resolve(dir, String(accountId));

/** Grava a imagem na subpasta da conta e devolve o nome do arquivo, ou null se o conteúdo não for JPG, PNG ou WebP. */
export function storeImage(dir: string, accountId: number, data: unknown): string | null {
  if (!Buffer.isBuffer(data) || data.length > MAX_IMAGE_BYTES) return null;
  const ext = extensionOf(data);
  if (!ext) return null;
  const file = `${randomBytes(16).toString('hex')}.${ext}`;
  mkdirSync(folder(dir, accountId), { recursive: true });
  writeFileSync(resolve(folder(dir, accountId), file), data, { mode: 0o600 });
  return file;
}

export function readImage(dir: string, accountId: number, file: string): Buffer | null {
  if (!isImageName(file)) return null;
  const path = resolve(folder(dir, accountId), file);
  return existsSync(path) ? readFileSync(path) : null;
}

export function removeImage(dir: string, accountId: number, file: string): void {
  if (isImageName(file)) rmSync(resolve(folder(dir, accountId), file), { force: true });
}

export function removeAllImages(dir: string, accountId: number): void {
  rmSync(folder(dir, accountId), { recursive: true, force: true });
}
