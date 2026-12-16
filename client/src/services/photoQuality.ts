export const qualities = ['Compact', 'Balanced', 'High'] as const;
export type Quality = typeof qualities[number];
const key = (user: string) => 'twine:photo-quality:' + user;

export function readQuality(user: string): Quality {
    try {
        const value = localStorage.getItem(key(user));
        return value === 'Compact' || value === 'Balanced' ? value : 'High';
    } catch {
        return 'High';
    }
}

export function saveQuality(user: string, quality: Quality): void {
    localStorage.setItem(key(user), quality);
}

export async function preparePhoto(file: File, quality: Quality): Promise<File> {
    if (quality === 'High' || file.type !== 'image/jpeg') return file;
    const limit = quality === 'Compact' ? 1280 : 2048;
    const bitmap = await createImageBitmap(file);
    try {
        const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw Error('Image processing unavailable');
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const encoded = await new Promise<Blob | null>(resolve =>
            canvas.toBlob(resolve, 'image/jpeg', quality === 'Compact' ? 0.5 : 0.8));
        if (encoded?.type !== 'image/jpeg') throw Error('JPEG encoding unavailable');
        return encoded.size < file.size ? new File([encoded], file.name, {type:file.type}) : file;
    } finally {
        bitmap.close();
    }
}
