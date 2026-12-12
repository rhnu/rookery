import type { TFunction } from "i18next";
import { ApiError } from "./api";

// The server uses English messages to distinguish errors with the same HTTP status.
export function requestError(t: TFunction, error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.detail) {
      case "Incorrect password.":
        return t("errors.password");
      case "Sign in to open your inbox.":
        return t("errors.session");
      case "Invalid browser request origin.":
        return t("errors.origin");
      case "Invalid folder":
        return t("errors.invalidFolder");
      case "Enter a valid folder name":
        return t("errors.folderName");
      case "A folder with that name already exists":
        return t("errors.duplicate");
      case "Invalid destination folder":
        return t("errors.destination");
      case "Folder does not exist":
        return t("errors.missingFolder");
      case "Message or attachment not found.":
        return t("errors.missing");
      case "Expected a valid JSON request.":
        return t("errors.invalidRequest");
      case "The server could not complete the request.":
        return t("errors.server");
      default:
        return error.detail || t("errors.http", { status: error.status });
    }
  }
  if (error instanceof TypeError) return t("errors.connection");
  if (error instanceof SyntaxError) return t("errors.invalidResponse");
  if (error instanceof Error && error.message === "This message is already being updated.") {
    return t("errors.busy");
  }
  return error instanceof Error && error.message ? error.message : t("errors.unknown");
}
