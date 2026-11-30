export const edLeadershipZohoFormStorageKey = "zoho-form-url:ed-leadership";

export function isPublicZohoFormUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      /^forms\.zohopublic\.(com|in)$/.test(url.hostname) &&
      !url.port &&
      !url.username &&
      !url.password &&
      /^\/[A-Za-z0-9_-]+\/form\/[A-Za-z0-9_-]+\/formperma\/[A-Za-z0-9_-]+\/?$/.test(
        url.pathname,
      )
    );
  } catch {
    return false;
  }
}
