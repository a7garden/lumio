import { HashRouter, Route, Routes } from "react-router-dom";
import { AppShell } from "@/components/app-shell";
import { DashboardPage } from "@/routes/dashboard";
import { LookDevPage } from "@/routes/lookdev";
import { StylePage } from "@/routes/style";
import { MusicPage } from "@/routes/music";
import { ProjectsPage } from "@/routes/projects";
import { RenderPage } from "@/routes/render";
import { ScreenplayPage } from "@/routes/screenplay";
import { SettingsPage } from "@/routes/settings";
import { ShotsPage } from "@/routes/shots";
import { TimelinePage } from "@/routes/timeline";
import { VoicesPage } from "@/routes/voices";
import { HistoryPage } from "@/routes/history";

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
          <Route path="projects" element={<ProjectsPage />} />
          <Route path="style" element={<StylePage />} />
          <Route path="references" element={<LookDevPage />} />
          <Route path="screenplay" element={<ScreenplayPage />} />
          <Route path="shots" element={<ShotsPage />} />
          <Route path="timeline" element={<TimelinePage />} />
          <Route path="voices" element={<VoicesPage />} />
          <Route path="music" element={<MusicPage />} />
          <Route path="render" element={<RenderPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="history" element={<HistoryPage />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}
