import { HashRouter, Route, Routes } from "react-router-dom";
import {
  Clapperboard,
  Film,
  Images,
  ListMusic,
  Mic,
  MonitorPlay,
  ScrollText,
} from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { PlaceholderPage } from "@/components/placeholder-page";
import { DashboardPage } from "@/routes/dashboard";
import { SettingsPage } from "@/routes/settings";

/**
 * Lumio routes.
 *
 * HashRouter is used (rather than BrowserRouter) because the production app is
 * served from `tauri://localhost` with no server-side routing; hash routing
 * keeps deep views stable without backend cooperation.
 */
export function App() {
  return (
    <HashRouter>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<DashboardPage />} />
          <Route
            path="projects"
            element={
              <PlaceholderPage
                icon={Clapperboard}
                titleKey="nav.projects"
                descriptionKey="app.tagline"
              />
            }
          />
          <Route
            path="references"
            element={
              <PlaceholderPage
                icon={Images}
                titleKey="nav.references"
                descriptionKey="app.tagline"
              />
            }
          />
          <Route
            path="screenplay"
            element={
              <PlaceholderPage
                icon={ScrollText}
                titleKey="nav.screenplay"
                descriptionKey="app.tagline"
              />
            }
          />
          <Route
            path="timeline"
            element={
              <PlaceholderPage
                icon={Film}
                titleKey="nav.timeline"
                descriptionKey="app.tagline"
              />
            }
          />
          <Route
            path="voices"
            element={
              <PlaceholderPage
                icon={Mic}
                titleKey="nav.voices"
                descriptionKey="app.tagline"
              />
            }
          />
          <Route
            path="music"
            element={
              <PlaceholderPage
                icon={ListMusic}
                titleKey="nav.music"
                descriptionKey="app.tagline"
              />
            }
          />
          <Route
            path="render"
            element={
              <PlaceholderPage
                icon={MonitorPlay}
                titleKey="nav.render"
                descriptionKey="app.tagline"
              />
            }
          />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}
