// Empty by default so the app uses same-origin /api routes behind Vite or Nginx.
export const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
