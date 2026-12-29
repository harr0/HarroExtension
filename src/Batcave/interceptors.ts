import { PaperbackInterceptor, Request, Response } from "@paperback/types";

export class CaveInterceptor extends PaperbackInterceptor {
  override async interceptRequest(request: Request): Promise<Request> {
    const isBatcaveDomain =
      request.url.includes("batcave.biz") ||
      request.url.includes("img.batcave.biz");

    const isImageRequest =
      request.url.includes("img.batcave.biz") ||
      request.url.includes("/uploads/") ||
      /\.(jpe?g|png|webp|gif|avif)(\?.*)?$/i.test(request.url);

    const isApiOrHtml = isBatcaveDomain && !isImageRequest;

    let referer = "https://batcave.biz";
    if (request.url.includes("readcomicsonline.ru")) {
      referer = "https://readcomicsonline.ru";
    }

    const headers: Record<string, string> = {
      ...request.headers,
      referer: referer,
      "user-agent": await Application.getDefaultUserAgent(),
    };

    if (!isApiOrHtml) {
      headers["accept"] = "image/avif,image/webp,image/apng,image/*,*/*;q=0.8";
      delete headers["x-requested-with"];
      delete headers["accept-encoding"];
      delete headers["origin"];
    } else {
      headers["origin"] = "https://batcave.biz";
      headers["accept"] =
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8";
      headers["accept-language"] = "en-US,en;q=0.5";
      headers["x-requested-with"] = "com.batcave.android";
    }

    request.headers = headers;
    return request;
  }

  override async interceptResponse(
    request: Request,
    response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    return data;
  }
}
