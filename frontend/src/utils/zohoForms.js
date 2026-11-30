export const edLeadershipZohoFormStorageKey = "zoho-form-url:ed-leadership";
export const customZohoFormsStorageKey = "zoho-custom-forms";
export const hiddenDefaultZohoFormsStorageKey = "zoho-hidden-default-forms";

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

export function getCustomZohoForms() {
  try {
    const saved = JSON.parse(
      window.localStorage.getItem(customZohoFormsStorageKey) ?? "[]",
    );
    if (!Array.isArray(saved)) return [];
    return saved.filter(
      (form) =>
        typeof form?.id === "string" &&
        typeof form?.title === "string" &&
        isPublicZohoFormUrl(form?.url),
    );
  } catch {
    return [];
  }
}

export function saveCustomZohoForms(forms) {
  window.localStorage.setItem(customZohoFormsStorageKey, JSON.stringify(forms));
}

export function getHiddenDefaultZohoForms() {
  try {
    const saved = JSON.parse(
      window.localStorage.getItem(hiddenDefaultZohoFormsStorageKey) ?? "[]",
    );
    return Array.isArray(saved)
      ? saved.filter((formId) => typeof formId === "string")
      : [];
  } catch {
    return [];
  }
}

export function saveHiddenDefaultZohoForms(formIds) {
  window.localStorage.setItem(
    hiddenDefaultZohoFormsStorageKey,
    JSON.stringify(formIds),
  );
}
