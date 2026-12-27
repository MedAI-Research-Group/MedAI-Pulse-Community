import React from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import { TooltipProvider } from "./components/ui/tooltip";
import { WorkspaceProvider, useWorkspace } from "./lib/workspace";
import App from "./App";
import "./styles.css";
function Notifications() {
  const { theme } = useWorkspace();
  return (
    <Toaster
      richColors
      closeButton
      position="bottom-right"
      theme={theme === "dark" ? "dark" : "light"}
    />
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <WorkspaceProvider>
      <TooltipProvider delayDuration={250}>
        <App />
        <Notifications />
      </TooltipProvider>
    </WorkspaceProvider>
  </React.StrictMode>,
);
