import {get} from 'node:https';
import dns from 'node:dns/promises';
import { isIP } from 'node:net';

export interface LinkPreviewData {
  url: string;
  title?: string;
  description?: string;
  imageUrl?: string;
  siteName?: string;
  faviconUrl?: string;
  type?: string;
}

interface CacheEntry {
  data: LinkPreviewData;
  timestamp: number;
}

/**
 * Service for extracting and caching link preview metadata from URLs
 * Supports Open Graph, Twitter Card, and basic HTML meta tags
 */
export class LinkPreviewService {
  private static previewCache: Map<string, CacheEntry> = new Map();
  private static readonly CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

  /**
   * Fetch and parse link preview data for a given URL
   * @param url - The URL to extract preview data from
   * @returns Promise resolving to link preview metadata
   */
  static async fetchPreview(url: string): Promise<LinkPreviewData | null> {
    if (!url || url.length > 2048) return null;
    const cached = this.getCachedPreview(url);
    if (cached) return cached;
    const signal = AbortSignal.timeout(8000);
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' || u.username || u.password || u.port ||
          isIP(u.hostname) || !/^[a-z0-9.-]+$/i.test(u.hostname) || !u.hostname.includes('.')) return null;
      const addresses = await Promise.race([
        dns.lookup(u.hostname, {all:true, family:4}),
        new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once:true})),
      ]);
      if (!addresses.length || addresses.some(a => isIP(a.address)!==4 || this.isPrivateIp(a.address))) return null;
      // Dial the checked IP directly, retaining the original TLS name and Host.
      // No pooled sockets, redirects, proxy environment or transparent decoding.
      const html = await new Promise<string>((resolve,reject) => {
        const request = get({
          hostname:addresses[0].address, port:443, servername:u.hostname, agent:false,
          path:u.pathname+u.search, signal, maxHeaderSize:16384,
          headers:{Host:u.hostname,Accept:'text/html','Accept-Encoding':'identity'},
        }, response => {
          const chunks: Buffer[] = [];
          let size = 0;
          const limit = 512 * 1024;
          const abort = () => { response.destroy(); reject(Error('Preview unavailable')); };
          response.on('error',reject);
          response.on('aborted',()=>reject(Error('Incomplete response')));
          if (response.statusCode!==200 ||
              !/^text\/html(?:;|$)/i.test(response.headers['content-type']||'') ||
              (response.headers['content-encoding']||'identity')!=='identity' ||
              Number(response.headers['content-length'])>limit) return abort();
          response.on('data',(chunk:Buffer)=>{
            size += chunk.length;
            if (size>limit) return abort();
            chunks.push(chunk);
          });
          response.once('end',()=>resolve(Buffer.concat(chunks).toString('utf8')));
        });
        request.on('error',reject);
      });
      const data = this.parseHtmlForPreview(html, url);
      if (data) {
        this.cleanupCache();
        if (this.previewCache.size >= 128) this.previewCache.delete(this.previewCache.keys().next().value!);
        this.previewCache.set(url,{data,timestamp:Date.now()});
      }
      return data;
    } catch { return null; }
  }

  private static isPrivateIp(ip: string): boolean {
    if (isIP(ip) === 4) {
      const octets = ip.split('.').map(Number);
      const [a, b] = octets;
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 169 && b === 254) return true; // link-local
      if (a === 172 && b >= 16 && b <= 31) return true; // private 172.16/12
      if (a === 192 && [0,88,168].includes(b)) return true;
      if (a === 198 && [18,19,51].includes(b)) return true;
      if (a === 203 && b === 0) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      return a >= 224;
    }
    return true;
  }

  /**
   * Parse HTML string to extract Open Graph, Twitter Card, and basic meta tags.
   *
   * Implemented with targeted regexes rather than a DOM parser on purpose. The
   * browser's DOMParser does not exist in Node, so the previous implementation
   * threw on every request and link previews silently never resolved; adding a
   * full HTML parser dependency is not warranted just to read <meta>, <title>
   * and <link> tags.
   *
   * @param html - Raw HTML content
   * @param url - Original URL for fallback values
   * @returns Extracted preview data or null if insufficient data
   */
  private static parseHtmlForPreview(html: string, url: string): LinkPreviewData | null {
    const previewData: LinkPreviewData = { url };

    // Index every <meta> tag by its property/name key. The first occurrence
    // wins, matching the precedence consumers expect for repeated og:* tags.
    const metaTags = new Map<string, string>();
    for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
      const attributes = this.parseHtmlAttributes(tag);
      const key = (attributes.property || attributes.name || '').toLowerCase();
      if (!key || !('content' in attributes)) {
        continue;
      }
      if (!metaTags.has(key)) {
        metaTags.set(key, attributes.content);
      }
    }

    const readMeta = (...keys: string[]): string | undefined => {
      for (const key of keys) {
        const value = metaTags.get(key);
        if (value && value.trim()) {
          return value.trim();
        }
      }
      return undefined;
    };

    // Open Graph tags (priority), then Twitter Card, then plain HTML.
    previewData.title = readMeta('og:title', 'twitter:title');
    previewData.description = readMeta('og:description', 'twitter:description');
    previewData.imageUrl = readMeta(
      'og:image',
      'og:image:url',
      'twitter:image',
      'twitter:image:src'
    );
    previewData.siteName = readMeta('og:site_name', 'application-name');
    previewData.type = readMeta('og:type');

    if (!previewData.title) {
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (titleMatch) {
        previewData.title = this.decodeHtmlEntities(titleMatch[1]).trim();
      }
    }

    if (!previewData.description) {
      previewData.description = readMeta('description');
    }

    // Favicon: preserve the previous precedence (icon, shortcut icon, then any
    // icon-ish rel such as apple-touch-icon).
    const linkTags = (html.match(/<link\b[^>]*>/gi) ?? []).map((tag) =>
      this.parseHtmlAttributes(tag)
    );
    const relOf = (attributes: Record<string, string>) => (attributes.rel || '').toLowerCase();
    const iconLink =
      linkTags.find((attributes) => relOf(attributes) === 'icon') ??
      linkTags.find((attributes) => relOf(attributes) === 'shortcut icon') ??
      linkTags.find((attributes) => relOf(attributes).includes('icon'));

    if (iconLink?.href) {
      previewData.faviconUrl = iconLink.href;
    }

    // Try to resolve relative URLs and only allow http/https schemes.
    const toSafeHttpUrl = (candidate: string, base: URL): string | undefined => {
      try {
        const resolved = new URL(candidate, base);
        return resolved.protocol === 'http:' || resolved.protocol === 'https:'
          ? resolved.toString()
          : undefined;
      } catch {
        return undefined;
      }
    };
    try {
      const baseUrl = new URL(url);
      if (previewData.imageUrl) {
        previewData.imageUrl = toSafeHttpUrl(previewData.imageUrl, baseUrl);
      }
      if (previewData.faviconUrl) {
        previewData.faviconUrl = toSafeHttpUrl(previewData.faviconUrl, baseUrl);
      }
    } catch {
      delete previewData.imageUrl;
      delete previewData.faviconUrl;
    }

    // Remove empty fields
    Object.keys(previewData).forEach(key => {
      if (previewData[key as keyof LinkPreviewData] === undefined ||
          previewData[key as keyof LinkPreviewData] === null ||
          previewData[key as keyof LinkPreviewData] === '') {
        delete previewData[key as keyof LinkPreviewData];
      }
    });

    // Return null if we barely got anything useful
    if (!previewData.title && !previewData.description && !previewData.imageUrl) {
      return null;
    }

    return previewData;
  }

  /**
   * Extract the attributes from a single HTML tag string.
   * Handles double-quoted, single-quoted and unquoted attribute values.
   */
  private static parseHtmlAttributes(tag: string): Record<string, string> {
    const attributes: Record<string, string> = {};
    const attributeRegex =
      /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

    let match: RegExpExecArray | null;
    while ((match = attributeRegex.exec(tag)) !== null) {
      const name = match[1].toLowerCase();
      const rawValue = match[2] ?? match[3] ?? match[4] ?? '';
      attributes[name] = this.decodeHtmlEntities(rawValue);
    }

    return attributes;
  }

  /**
   * Decode the HTML entities that commonly appear in meta tag content.
   */
  private static decodeHtmlEntities(value: string): string {
    if (!value.includes('&')) {
      return value;
    }

    const fromCodePoint = (digits: string, radix: number): string => {
      const parsed = parseInt(digits, radix);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 0x10ffff) {
        return '';
      }
      try {
        return String.fromCodePoint(parsed);
      } catch {
        return '';
      }
    };

    // &amp; is decoded last so that e.g. "&amp;lt;" does not become "<".
    return value
      .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => fromCodePoint(hex, 16))
      .replace(/&#(\d+);/g, (_match, dec: string) => fromCodePoint(dec, 10))
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&');
  }

  /**
   * Clean up expired cache entries
   * Called periodically to prevent memory leaks
   */
  private static readonly MAX_CACHE_ENTRIES = 2000;

  private static cleanupCache(): void {
    const now = Date.now();
    for (const [url, cacheEntry] of this.previewCache.entries()) {
      if (now - cacheEntry.timestamp! > this.CACHE_TTL_MS) {
        this.previewCache.delete(url);
      }
    }
    while (this.previewCache.size > this.MAX_CACHE_ENTRIES) {
      const oldestKey = this.previewCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.previewCache.delete(oldestKey);
    }
  }

  /**
   * Get cached preview data without fetching
   * @param url - URL to check cache for
   * @returns Cached preview data or null if not found/expired
   */
  static getCachedPreview(url: string): LinkPreviewData | null {
    const cached = this.previewCache.get(url);
    if (cached && Date.now() - cached.timestamp! < this.CACHE_TTL_MS) {
      return cached.data;
    }
    return null;
  }
}
