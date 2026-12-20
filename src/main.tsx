
  import { createRoot } from "react-dom/client";
  import App from "./app/App.tsx";
  import "./styles/index.css";
  // Initialize i18next before any component that calls useTranslation renders.
  import "./i18n";
  // Phase 6 (F-1): registers the API error localizer used by apiFetch.
  import "./i18n/apiError";

  createRoot(document.getElementById("root")!).render(<App />);
  