// the page says where the server is, as it registers this file
const api = new URL(location.href).searchParams.get("apiUrl") || location.origin;
importScripts(new URL("/api/push/sw.js", api).href);
