const rasterTypes=new Set(['image/png','image/jpeg','image/gif','image/webp','image/avif']);
export const isAgyRasterMime = (mime: string) => rasterTypes.has(mime);
