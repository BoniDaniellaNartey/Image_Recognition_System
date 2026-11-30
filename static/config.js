// Optional frontend runtime configuration.
// Leave apiBaseUrl empty ("") when served from the same FastAPI origin.
// To connect a static Vercel frontend to an external FastAPI backend (e.g. Render/Railway),
// set apiBaseUrl to that backend's HTTPS URL without a trailing slash.
window.APP_CONFIG = {
    apiBaseUrl: ""
};
