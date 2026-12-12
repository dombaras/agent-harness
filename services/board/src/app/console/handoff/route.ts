import { consoleHandoff } from "@/lib/console-handoff";

/** Route shell for the one-click handoff; logic + tests live in the lib. */
export function GET(request: Request) {
  return consoleHandoff(request);
}
