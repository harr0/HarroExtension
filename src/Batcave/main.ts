import {
  Chapter,
  ChapterDetails,
  ChapterProviding,
  Cookie,
  CloudflareBypassRequestProviding,
  CookieStorageInterceptor,
  CloudflareError,
  ContentRating,
  DiscoverSection,
  DiscoverSectionItem,
  DiscoverSectionProviding,
  DiscoverSectionType,
  Extension,
  MangaProviding,
  PagedResults,
  Request,
  SearchQuery,
  SearchResultItem,
  SearchResultsProviding,
  SourceManga,
  TagSection,
} from "@paperback/types";
import * as cheerio from "cheerio";
import { CheerioAPI } from "cheerio";
import { URLBuilder } from "../utils/url-builder/base";
import { CaveInterceptor } from "./interceptors";
import { Metadata } from "./model";

const baseUrl = "https://batcave.biz";
const CHAPTER_DATA_URL = `${baseUrl}/engine/ajax/controller.php?mod=api&action=reader/getChapterData`;

/** Payload embedded in `window.__DATA__` on reader pages. */
interface ReaderPayload {
  images?: string[];
  pages?: number;
  /** Proof-of-work reader key; when present, images must be hydrated. */
  rk?: string;
  /** Proof-of-work mode: "e" or "r". */
  rp?: string;
  /** Proof-of-work difficulty in bits (default 11). */
  rv?: number;
  news_id?: number;
  chapter_id?: number;
  xhash?: string;
}

const GENRE_LIST = [
  { id: "g=1", value: "Action" },
  { id: "g=2", value: "Adventure" },
  { id: "g=3", value: "Anthology" },
  { id: "g=4", value: "Anthropomorphic" },
  { id: "g=5", value: "Biography" },
  { id: "g=6", value: "Children" },
  { id: "g=7", value: "Comedy" },
  { id: "g=8", value: "Crime" },
  { id: "g=9", value: "Drama" },
  { id: "g=10", value: "Family" },
  { id: "g=11", value: "Fantasy" },
  { id: "g=12", value: "Fighting" },
  { id: "g=13", value: "Graphic Novels" },
  { id: "g=14", value: "Historical" },
  { id: "g=15", value: "Horror" },
  { id: "g=16", value: "Leading Ladies" },
  { id: "g=17", value: "LGBTQ" },
  { id: "g=18", value: "Literature" },
  { id: "g=19", value: "Manga" },
  { id: "g=20", value: "Martial Arts" },
  { id: "g=21", value: "Mature" },
  { id: "g=22", value: "Military" },
  { id: "g=23", value: "Mini-Series" },
  { id: "g=24", value: "Movies & TV" },
  { id: "g=25", value: "Music" },
  { id: "g=26", value: "Mystery" },
  { id: "g=27", value: "Mythology" },
  { id: "g=28", value: "Personal" },
  { id: "g=29", value: "Political" },
  { id: "g=30", value: "Post-Apocalyptic" },
  { id: "g=31", value: "Psychological" },
  { id: "g=32", value: "Pulp" },
  { id: "g=33", value: "Religious" },
  { id: "g=34", value: "Robots" },
  { id: "g=35", value: "Romance" },
  { id: "g=36", value: "Satire" },
  { id: "g=37", value: "School Life" },
  { id: "g=38", value: "Sci-Fi" },
  { id: "g=39", value: "Slice of Life" },
  { id: "g=40", value: "Sport" },
  { id: "g=41", value: "Spy" },
  { id: "g=42", value: "Superhero" },
  { id: "g=43", value: "Supernatural" },
  { id: "g=44", value: "Suspense" },
  { id: "g=45", value: "Teen" },
  { id: "g=46", value: "Thriller" },
  { id: "g=47", value: "Vampires" },
  { id: "g=48", value: "Video Games" },
  { id: "g=49", value: "War" },
  { id: "g=50", value: "Western" },
  { id: "g=51", value: "Zombies" },
];


type BatcaveImplementation = Extension &
  SearchResultsProviding &
  MangaProviding &
  ChapterProviding &
  CloudflareBypassRequestProviding &
  DiscoverSectionProviding;

export class BatcaveExtension implements BatcaveImplementation {
  requestManager = new CaveInterceptor("main");
  cookieStorageInterceptor = new CookieStorageInterceptor({
    storage: "stateManager",
  });
  private xhashByNewsId = new Map<string, string>();

  async initialise(): Promise<void> {
    this.requestManager.registerInterceptor();
    this.cookieStorageInterceptor.registerInterceptor();
    await this.syncWebViewUserAgent();
  }

  private webViewUserAgent = "";

  /** Sanitize cookies for executeInWebView: ensure expires is always a Date */
  private get sanitizedCookies() {
    const farFuture = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
    return this.cookieStorageInterceptor.cookies.map((c) => ({
      ...c,
      expires: c.expires instanceof Date ? c.expires : farFuture,
    }));
  }

  private async syncWebViewUserAgent(): Promise<void> {
    try {
      const { result } = await Application.executeInWebView({
        source: {
          html: "<!doctype html><html><head></head><body></body></html>",
          baseUrl: `${baseUrl}/`,
          loadCSS: false,
          loadImages: false,
        },
        inject: "return navigator.userAgent;",
        storage: { cookies: [] },
      });
      if (typeof result === "string" && result.trim()) {
        this.webViewUserAgent = result.trim();
      }
    } catch {
      // ignore
    }
  }

  private async runInWebView(inject: string): Promise<{ status: number; body: string }> {
    const { result, storage } = await Application.executeInWebView({
      source: {
        html: "<!doctype html><html><head></head><body></body></html>",
        baseUrl: `${baseUrl}/`,
        loadCSS: false,
        loadImages: false,
      },
      inject,
      storage: { cookies: this.sanitizedCookies },
    });

    if (storage?.cookies?.length) {
      for (const cookie of storage.cookies) {
        if (cookie.expires && cookie.expires.getTime() <= Date.now()) continue;
        this.cookieStorageInterceptor.setCookie(cookie);
      }
    }

    const parsed =
      typeof result === "string"
        ? (JSON.parse(result) as { status: number; body: string })
        : (result as { status: number; body: string });

    return { status: parsed?.status ?? 0, body: parsed?.body ?? "" };
  }

  private async webViewFetch(
    url: string,
    method: string = "GET",
  ): Promise<{ status: number; body: string }> {
    const inject = `
      const res = await fetch(${JSON.stringify(url)}, {
        method: ${JSON.stringify(method)},
        headers: {
          "x-requested-with": "com.batcave.android",
          "referer": ${JSON.stringify(baseUrl)},
        },
        credentials: "include",
        redirect: "follow",
      });
      const text = await res.text();
      return JSON.stringify({ status: res.status, body: text });
    `;
    return this.runInWebView(inject);
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return [
      {
        id: "popular_section",
        title: "Popular",
        type: DiscoverSectionType.featured,
      },
      {
        id: "catalogue_section",
        title: "Catalogue",
        type: DiscoverSectionType.simpleCarousel,
      },
      {
        id: "new_comic_section",
        title: "New Comics",
        type: DiscoverSectionType.simpleCarousel,
      },
      { id: "genres", title: "Genres", type: DiscoverSectionType.genres },
    ];
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata?: Metadata,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    switch (section.id) {
      case "popular_section":
        return this.getPopularSectionItems(section);
      case "catalogue_section":
        return this.getCatalogueSectionItems(section, metadata);
      case "new_comic_section":
        return this.getNewComicsSectionItems(section, metadata);
      case "genres":
        return this.getGenreSectionItems(section);
      default:
        return { items: [] };
    }
  }

  async getSearchResults(
    query: SearchQuery<Metadata>,
    metadata: Metadata | undefined,
    _sortingOption?: unknown,
  ): Promise<PagedResults<SearchResultItem>> {
    const page = metadata?.page ?? 1;

    // Check if genre was selected via metadata (from genre discover section)
    const genreId = metadata?.genreId as string | undefined;
    if (genreId) {
      const genreUrl = genreId.startsWith("http")
        ? genreId
        : `${baseUrl}/ComicList/${genreId}/`;
      return this.getGenreSearchQuery(genreUrl, metadata);
    }

    // Fall back to Catalogue if no title
    if (!query.title) {
      const catalogueResults = await this.getCatalogueSectionItems(
        {
          id: "catalogue_section",
          title: "",
          type: DiscoverSectionType.simpleCarousel,
        },
        metadata,
      );
      return {
        items: catalogueResults.items
          .map((item) => {
            if (item.type === "simpleCarouselItem") {
              const searchItem: SearchResultItem = {
                mangaId: item.mangaId,
                title: item.title,
                imageUrl: item.imageUrl,
                subtitle: item.subtitle,
                metadata: item.metadata,
              };
              return searchItem;
            }
            return null;
          })
          .filter((item): item is SearchResultItem => item !== null),
        metadata: catalogueResults.metadata,
      };
    }

    // Standard title search
    let $ = await this.fetchCheerio({ url: this.buildSearchUrl(query.title, page), method: "GET" });
    let searchResults = this.parseReadedList($);

    if (searchResults.length === 0) {
      const relaxed = relaxSearchTitle(query.title);
      if (relaxed && relaxed !== query.title) {
        $ = await this.fetchCheerio({ url: this.buildSearchUrl(relaxed, page), method: "GET" });
        searchResults = this.parseReadedList($);
      }
    }

    return {
      items: searchResults,
      metadata: hasNextPage($) ? { page: page + 1 } : undefined,
    };
  }

  buildSearchUrl(title: string, page: number): string {
    const urlBuilder = new URLBuilder(baseUrl).addPath("search").addPath(title, true);

    if (page > 1) {
      urlBuilder.addPath("page").addPath(page.toString());
    }

    return urlBuilder.build();
  }

  parseReadedList($: CheerioAPI): SearchResultItem[] {
    const searchResults: SearchResultItem[] = [];
    const seen = new Set<string>();

    // Layout A: .readed cards (search results, some catalogue pages)
    $("#dle-content .readed").each((_, element) => {
      const unit = $(element);
      if (unit.closest("aside, .sidebar, .side-block, .rcol").length > 0) return;

      const infoLink = unit.find(".readed__title a");
      const title = infoLink.text().trim();
      const imgEl = unit.find(".readed__img img");
      const image = absoluteUrl(imgEl.attr("data-src") || imgEl.attr("src"));
      const mangaId = parseMangaId(infoLink.attr("href"));
      const latestChapterText = unit.find(".readed__info li:last-child").text().trim();
      const latestChapter = latestChapterText
        .replace("Last issue:", "")
        .trim()
        .replace(/.*#(\d+).*/, "#$1");

      if (!mangaId || !title || seen.has(mangaId)) return;
      seen.add(mangaId);

      searchResults.push({
        mangaId,
        imageUrl: image,
        title,
        subtitle: latestChapter || undefined,
        metadata: undefined,
      });
    });

    // Layout B: .poster.grid-item cards (genre pages, catalogue pages)
    if (searchResults.length === 0) {
      $("#dle-content .poster.grid-item").each((_, element) => {
        const unit = $(element);
        if (unit.closest("aside, .sidebar, .side-block, .rcol").length > 0) return;

        const title = unit.find(".poster__title").text().trim();
        const imgEl = unit.find(".poster__img img");
        const image = absoluteUrl(imgEl.attr("data-src") || imgEl.attr("src"));
        const mangaId = parseMangaId(unit.attr("href") || unit.find("a").first().attr("href"));

        if (!mangaId || !title || seen.has(mangaId)) return;
        seen.add(mangaId);

        searchResults.push({
          mangaId,
          imageUrl: image,
          title,
          subtitle: undefined,
          metadata: undefined,
        });
      });
    }

    return searchResults;
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    // Expected mangaId: 6975-invincible-2003
    const request = { url: mangaUrl(mangaId), method: "GET" };

    const $ = await this.fetchCheerio(request);

    const title = $("h1").first().text().trim();
    const image = absoluteUrl($(".page__poster img").attr("src"));
    const description = $(".page__text").text().trim();

    const ratingMatch = /(\d+(\.\d+)?)/.exec($(".page__poster-rating-score").first().text());
    const rating = ratingMatch ? parseFloat(ratingMatch[1]) : 0;

    const statusText = $(".page__list li")
      .filter((_, el) => $(el).text().includes("Release type"))
      .first()
      .text()
      .toLowerCase();

    const status = statusText.includes("completed")
      ? "COMPLETED"
      : statusText.includes("ongoing")
        ? "ONGOING"
        : "UNKNOWN";

    const tags: TagSection[] = [];
    const genres: string[] = [];

    $(".page__tags a").each((_, element) => {
      genres.push($(element).text().trim());
    });

    if (genres.length > 0) {
      tags.push({
        id: "genres",
        title: "Genres",
        tags: genres.map((genre) => ({
          id: genre.toLowerCase().replace(/[^a-z0-9]/g, ""),
          title: genre,
        })),
      });
    }

    return {
      mangaId: mangaId,
      mangaInfo: {
        primaryTitle: title,
        secondaryTitles: [],
        thumbnailUrl: image,
        synopsis: description,
        rating: rating,
        contentRating: ContentRating.EVERYONE,
        status: status,
        tagGroups: tags,
      },
    };
  }

   async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    // Expected mangaId format: 6975-invincible-2003
    const request = {
      url: mangaUrl(sourceManga.mangaId),
      method: "GET",
    };
    const $ = await this.fetchCheerio(request);
    const chapters: Chapter[] = [];

    interface ChapterData {
      id: number;
      title?: string;
      posi: number;
      date?: string;
    }

    const parsedData = parseData<{ chapters?: ChapterData[]; xhash?: string }>($);
    const newsId = parseNewsId(sourceManga.mangaId);
    if (newsId && parsedData?.xhash) {
      this.xhashByNewsId.set(newsId, parsedData.xhash);
    }

    if (parsedData?.chapters) {
      parsedData.chapters.forEach((chapter: ChapterData) => {
        if (chapter.id && typeof chapter.id === "number") {
          chapters.push({
            chapterId: chapter.id.toString(),
            title: chapter.title?.trim() || `Chapter ${chapter.posi}`,
            sourceManga,
            chapNum: chapter.posi,
            publishDate: parsePublishDate(chapter.date),
            volume: 0,
            langCode: "🇬🇧",
          });
        }
      });
    }

    return chapters;
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const newsId = parseNewsId(chapter.sourceManga.mangaId);
    if (!newsId) {
      throw new Error(`Could not read a news id from mangaId "${chapter.sourceManga.mangaId}"`);
    }

    let xhash = this.xhashByNewsId.get(newsId) ?? "";
    if (!xhash) {
      const $info = await this.fetchCheerio({
        url: mangaUrl(chapter.sourceManga.mangaId),
        method: "GET",
      });
      const infoPayload = parseData<{ xhash?: string }>($info);
      xhash = infoPayload?.xhash ?? "";
      if (xhash) this.xhashByNewsId.set(newsId, xhash);
    }

    const readerPageUrl = `${baseUrl}/reader/${newsId}/${chapter.chapterId}${xhash}`;

    // Fetch the reader page to get window.__DATA__ which contains
    // rk (reader key), rp, rv for the proof-of-work challenge,
    // plus initial images and page count.
    const $ = await this.fetchCheerio({ url: readerPageUrl, method: "GET" });
    const payload = parseData<ReaderPayload>($);

    if (!payload) {
      throw new Error(`No reader data found for chapter "${chapter.chapterId}".`);
    }

    let pages: string[] = [];
    const rk = payload.rk ?? "";
    const pageCount = typeof payload.pages === "number" && payload.pages > 0 ? payload.pages : undefined;

    // If the reader has a proof-of-work key (rk) and more than 1 page,
    // we must solve the challenge and POST to the hydration API to get
    // the real image URLs. Without this, we only get placeholder/encrypted
    // thumbnails that render as grey bars.
    if (rk && (payload.pages ?? 0) > 1) {
      try {
        pages = await this.fetchHydratedChapterImages(
          newsId,
          chapter.chapterId,
          payload,
          readerPageUrl,
        );
      } catch (err) {
        if (err instanceof CloudflareError) throw err;
        // Fall through to use payload.images as a last resort
      }
    }

    // Fallback: use the images directly from window.__DATA__
    // (works when no proof-of-work is required)
    if (pages.length === 0) {
      const rawImages = payload.images ?? [];
      const scopedImages = pageCount ? rawImages.slice(0, pageCount) : rawImages;
      pages = scopedImages.map(absoluteUrl).filter((u) => u.length > 0);
    }

    return {
      id: chapter.chapterId,
      mangaId: chapter.sourceManga.mangaId,
      pages,
    };
  }

  /**
   * Solve the proof-of-work challenge and POST to the batcave.biz hydration
   * API to retrieve the real (unencrypted) chapter image URLs.
   *
   * The reader page embeds rk (reader key), rp ("e" or "r"), and rv
   * (difficulty in bits, default 11) in window.__DATA__. The client must
   * find a nonce whose SHA-256 hash has rv leading zero bits.
   *
   * We run the proof-of-work and the POST inside a WebView because:
   *   1. The WebView has crypto.subtle for SHA-256
   *   2. The WebView carries the authenticated cookies
   *   3. The server validates referer/origin headers
   */
  private async fetchHydratedChapterImages(
    newsId: string,
    chapterId: string,
    payload: ReaderPayload,
    readerPageUrl: string,
  ): Promise<string[]> {
    const rk = payload.rk ?? "";
    const rp = payload.rp === "e" ? "e" : "r";
    const rv = Math.max(8, Math.min(14, payload.rv ?? 11));

    const inject = `
      // --- Proof-of-work solver using crypto.subtle ---
      const HEX = "0123456789abcdef";
      function randomHex(len) {
        let out = "";
        for (let i = 0; i < len; i++) out += HEX[Math.floor(Math.random() * 16)];
        return out;
      }

      function asciiBytes(str) {
        const bytes = new Uint8Array(str.length);
        for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 0xff;
        return bytes;
      }

      async function solveProof(rk, rp, bits) {
        const rn = randomHex(16);
        const prefix = rk + "|" + rn + "|" + rp + "|";
        for (let nonce = 0; ; nonce++) {
          const data = asciiBytes(prefix + nonce);
          const hash = await crypto.subtle.digest("SHA-256", data);
          const view = new DataView(hash);
          const word = view.getUint32(0);
          if (word >>> (32 - bits) === 0) {
            return { rn: rn, rs: String(nonce) };
          }
        }
      }

      try {
        const proof = await solveProof(
          ${JSON.stringify(rk)},
          ${JSON.stringify(rp)},
          ${rv}
        );

        const body = JSON.stringify({
          news_id: ${/^\d+$/.test(newsId) ? newsId : JSON.stringify(newsId)},
          chapter_id: ${/^\d+$/.test(chapterId) ? chapterId : JSON.stringify(chapterId)},
          rk: ${JSON.stringify(rk)},
          rn: proof.rn,
          rs: proof.rs,
          rp: ${JSON.stringify(rp)},
          hydrate: 1,
        });

        const res = await fetch(
          ${JSON.stringify(CHAPTER_DATA_URL)},
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "accept": "application/json, text/javascript, */*; q=0.01",
              "x-requested-with": "XMLHttpRequest",
              "referer": ${JSON.stringify(readerPageUrl)},
            },
            credentials: "include",
            body: body,
          }
        );

        const json = await res.json();
        if (json.success === false) {
          return JSON.stringify({ error: json.error || "rejected", images: [] });
        }

        const images = (json.data && json.data.images) || [];
        const pages = (json.data && json.data.pages) || images.length;
        const scoped = images.slice(0, pages);

        return JSON.stringify({ images: scoped });
      } catch (e) {
        return JSON.stringify({ error: String(e), images: [] });
      }
    `;

    const { result, storage } = await Application.executeInWebView({
      source: {
        html: "<!doctype html><html><head></head><body></body></html>",
        baseUrl: `${baseUrl}/`,
        loadCSS: false,
        loadImages: false,
      },
      inject,
      storage: { cookies: this.sanitizedCookies },
    });

    // Persist any cookies returned by the WebView
    if (storage?.cookies?.length) {
      for (const cookie of storage.cookies) {
        if (cookie.expires && cookie.expires.getTime() <= Date.now()) continue;
        this.cookieStorageInterceptor.setCookie(cookie);
      }
    }

    const parsed =
      typeof result === "string"
        ? (JSON.parse(result) as { images?: string[]; error?: string })
        : (result as { images?: string[]; error?: string });

    if (parsed?.error) {
      throw new Error(`Chapter hydration failed: ${parsed.error}`);
    }

    const images = (parsed?.images ?? [])
      .map(absoluteUrl)
      .filter((u) => u.length > 0);

    return images;
  }

  async getCatalogueSectionItems(
    _section: DiscoverSection,
    metadata?: Metadata,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const page = metadata?.page ?? 1;
    const collectedIds = metadata?.collectedIds ?? [];
    const url = page > 1 ? `${baseUrl}/ComicList/page/${page}/` : `${baseUrl}/ComicList/`;

    const $ = await this.fetchCheerio({ url, method: "GET" });
    const parsed = this.parseReadedList($);
    const items: DiscoverSectionItem[] = [];

    for (const item of parsed) {
      if (!collectedIds.includes(item.mangaId)) {
        collectedIds.push(item.mangaId);
        items.push(
          createDiscoverSectionItem({
            id: item.mangaId,
            image: item.imageUrl,
            title: item.title,
            subtitle: item.subtitle,
            type: "simpleCarouselItem",
          }),
        );
      }
    }

    return {
      items,
      metadata: hasNextPage($) ? { page: page + 1, collectedIds } : undefined,
    };
  }

  async getPopularSectionItems(
    _section: DiscoverSection,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const metadata: Metadata = { page: 1, collectedIds: [] };
    const page = metadata?.page ?? 1;
    const collectedIds = metadata?.collectedIds ?? [];

    const request = {
      url: baseUrl,
      method: "GET",
    };

    const $ = await this.fetchCheerio(request);
    const items: DiscoverSectionItem[] = [];

    $(".poster.grid-item").each((_, element) => {
      const unit = $(element);
      const title = unit.find(".poster__title").text().trim();
      const imgEl = unit.find(".poster__img img");
      const image = absoluteUrl(imgEl.attr("data-src") || imgEl.attr("src"));
      const mangaId = parseMangaId(unit.attr("href"));
      const rating = unit.find(".poster__label--rate").text().trim();

      if (title && mangaId && !collectedIds.includes(mangaId)) {
        collectedIds.push(mangaId);
        items.push({
          mangaId: mangaId,
          imageUrl: image,
          title: title,
          supertitle: `Rating: ${rating}`,
          type: "featuredCarouselItem",
        });
      }
    });

    const hasNextPage = !!$(".panel-page-number .page-blue").next().length;

    return {
      items: items,
      metadata: hasNextPage ? { page: page + 1, collectedIds } : undefined,
    };
  }

  async getNewComicsSectionItems(
    _section: DiscoverSection,
    metadata?: Metadata,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const page = metadata?.page ?? 1;
    const collectedIds = metadata?.collectedIds ?? [];

    const request = {
      url: page > 1 ? `${baseUrl}/page/${page}/` : `${baseUrl}/`,
      method: "GET",
    };

    const $ = await this.fetchCheerio(request);
    const items: DiscoverSectionItem[] = [];

    // Use the content container's id so we only target the current list
    $("#content-load .latest.grid-item").each((_, element) => {
      const unit = $(element);
      // Target the anchor inside .latest__title to keep inner icons out of the title text
      const title = unit.find(".latest__title a").clone().children().remove().end().text().trim();
      const imgEl = unit.find(".latest__img img");
      const image = absoluteUrl(imgEl.attr("data-src") || imgEl.attr("src"));
      // Grab the href from the title anchor rather than using closest()
      const mangaId = parseMangaId(unit.find(".latest__title a").attr("href"));
      const latestChapter = unit.find(".latest__chapter a").text().trim();

      if (title && mangaId && !collectedIds.includes(mangaId)) {
        collectedIds.push(mangaId);
        items.push(
          createDiscoverSectionItem({
            id: mangaId,
            image: image,
            title: title,
            subtitle: latestChapter,
            type: "simpleCarouselItem",
          }),
        );
      }
    });

    const hasNextPage = !!$(".pagination__btn-loader a").length;

    return {
      items: items,
      metadata: hasNextPage ? { page: page + 1, collectedIds } : undefined,
    };
  }

    async getGenreSectionItems(
    _section: DiscoverSection,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    return {
      items: GENRE_LIST.map((item) => ({
        type: "genresCarouselItem",
        searchQuery: {
          title: "",
          metadata: { genreId: item.id },
        },
        name: item.value,
        metadata: undefined,
      })),
    };
  }


  async getGenreSearchQuery(
    genreId: string,
    metadata: { page?: number; collectedIds?: string[] } | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    const page = metadata?.page ?? 1;
    const baseGenreUrl = genreId.startsWith("http")
      ? genreId.replace(/\/+$/, "")
      : `${baseUrl}/ComicList/${genreId.replace(/^\/+|\/+$/g, "")}`;
    const pagedUrl = page > 1 ? `${baseGenreUrl}/page/${page}/` : `${baseGenreUrl}/`;

    const $ = await this.fetchCheerio({ url: pagedUrl, method: "GET" });

    return {
      items: this.parseReadedList($),
      metadata: hasNextPage($) ? { page: page + 1 } : undefined,
    };
  }

  getMangaShareUrl(mangaId: string): string {
    return mangaUrl(mangaId);
  }
  
  async saveCloudflareBypassCookies(cookies: Cookie[]): Promise<void> {
    for (const cookie of this.cookieStorageInterceptor.cookies) {
      this.cookieStorageInterceptor.deleteCookie(cookie);
    }

    for (const cookie of cookies) {
      if (cookie.expires && cookie.expires.getTime() <= Date.now()) {
        continue;
      }
      this.cookieStorageInterceptor.setCookie(cookie);

      // Also set a copy scoped to all *.batcave.biz subdomains so that
      // auth cookies reach img.batcave.biz when loading comic images.
      const domain = cookie.domain ?? "";
      if (
        domain === "batcave.biz" ||
        domain === "www.batcave.biz" ||
        domain === ".batcave.biz"
      ) {
        this.cookieStorageInterceptor.setCookie({
          ...cookie,
          domain: ".batcave.biz",
        });
      }
    }
  }

  async fetchCheerio(request: Request): Promise<CheerioAPI> {
    const { status, body } = await this.webViewFetch(
      request.url,
      request.method ?? "GET",
    );

    if (
      status === 503 ||
      status === 403 ||
      isBotCheckPage(body) ||
      isLoginWall(body)
    ) {
      throw new CloudflareError({
        url: baseUrl,
        method: "GET",
        headers: {
          referer: baseUrl,
          origin: baseUrl,
        },
      } as Request);
    }

    return cheerio.load(body);
  }
}

function parseMangaId(href: string | undefined): string | undefined {
  if (!href) return undefined;
  const slug = cleanMangaId(href);
  return slug.length > 0 ? toMangaId(slug) : undefined;
}

const SAFE_ID = /^[A-Za-z0-9-]+$/;
const ENCODED_ID = /^(\d*)-?hx-([0-9a-f]+)$/i;

function toMangaId(slug: string): string {
  if (SAFE_ID.test(slug)) return slug;

  const newsId = /^(\d+)-/.exec(slug)?.[1] ?? "";
  const rest = newsId ? slug.slice(newsId.length + 1) : slug;
  return `${newsId}-hx-${toHex(rest)}`;
}

function toSlug(mangaId: string): string {
  const id = cleanMangaId(mangaId);
  const match = ENCODED_ID.exec(id);
  if (!match) return id;

  const rest = fromHex(match[2]);
  return match[1] ? `${match[1]}-${rest}` : rest;
}

function toHex(value: string): string {
  let hex = "";
  for (let i = 0; i < value.length; i++) {
    hex += value.charCodeAt(i).toString(16).padStart(4, "0");
  }
  return hex;
}

function fromHex(hex: string): string {
  let value = "";
  for (let i = 0; i + 4 <= hex.length; i += 4) {
    value += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  }
  return value;
}

function cleanMangaId(mangaId: string): string {
  return mangaId
    .trim()
    .replace(/^https?:/i, "")
    .replace(/^\/\/[^/]+/, "")
    .replace(/[?#].*$/, "")
    .replace(/^\/+/, "")
    .replace(/\.html?$/i, "")
    .replace(/\/+$/, "")
    .trim();
}

function mangaUrl(mangaId: string): string {
  const path = toSlug(mangaId).split("/").map(encodeURIComponent).join("/");
  return `${baseUrl}/${path}.html`;
}

function parseNewsId(mangaId: string): string | undefined {
  return /^(\d+)/.exec(toSlug(mangaId))?.[1];
}

function absoluteUrl(raw: string | undefined): string {
  const url = (raw ?? "").replace(/\\\//g, "/").trim();
  if (!url) return "";
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("//")) return `https:${url}`;
  return `${baseUrl}/${url.replace(/^\/+/, "")}`;
}

/**
 * Rewrite a chapter image URL to use the img.batcave.biz CDN.
 * Cover/thumbnail images stay on batcave.biz (they work fine there),
 * but full chapter page images must come from the CDN.
 */
function toCdnUrl(url: string): string {
  // Already on the CDN or a different host -- leave it alone
  if (url.includes("img.batcave.biz")) return url;
  if (!url.includes("batcave.biz")) return url;

  // Replace the host with the image CDN
  return url.replace(
    /^(https?:\/\/)(www\.)?batcave\.biz\//i,
    "$1img.batcave.biz/",
  );
}

function isBotCheckPage(html: string): boolean {
  return (
    /\.open\(\s*["']POST["']\s*,\s*["']\/_v["']/.test(html) ||
    (html.includes("pow_nonce") && html.includes("pow_hash"))
  );
}

function isLoginWall(html: string): boolean {
  return (
    html.includes("Sign in to keep reading") ||
    (html.includes("do=auth-social") && html.includes("do=regin"))
  );
}

function parsePublishDate(date: string | undefined): Date | undefined {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec((date ?? "").trim());
  if (!match) return undefined;

  const [, day, month, year] = match;
  return new Date(`${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`);
}

function hasNextPage($: CheerioAPI): boolean {
  const currentPage = parseInt($(".pagination__pages > span").first().text()) || 1;
  return (
    $(".pagination__pages > a").filter((_, el) => {
      const pageNum = parseInt($(el).text());
      return !isNaN(pageNum) && pageNum > currentPage;
    }).length > 0
  );
}

function relaxSearchTitle(title: string): string {
  return title
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function createDiscoverSectionItem(options: {
  id: string;
  image: string;
  title: string;
  subtitle?: string;
  type: "simpleCarouselItem";
}): DiscoverSectionItem {
  return {
    type: options.type,
    mangaId: options.id,
    imageUrl: options.image,
    title: options.title,
    subtitle: options.subtitle,
    metadata: undefined,
  };
}

function parseData<T>($: CheerioAPI): T | undefined {
  for (const element of $("script").toArray()) {
    const body = $(element).html() ?? "";
    const idx = body.indexOf("window.__DATA__");
    if (idx === -1) continue;
    const eqIdx = body.indexOf("=", idx);
    if (eqIdx === -1) continue;
    const start = body.indexOf("{", eqIdx);
    if (start === -1) continue;

    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < body.length; i++) {
      const ch = body[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = inString;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(body.slice(start, i + 1)) as T;
          } catch {
            break;
          }
        }
      }
    }
  }
  return undefined;
}

export const Batcave = new BatcaveExtension();
