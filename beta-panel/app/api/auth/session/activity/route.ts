import { handleSessionPost } from "@/lib/bff-handlers";
import { cookiesFromRequest } from "@/lib/request-cookies";

export function POST(request: Request) {
  return handleSessionPost(request, cookiesFromRequest(request), "activity");
}
