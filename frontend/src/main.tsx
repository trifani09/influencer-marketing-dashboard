import React from "react";
import ReactDOM from "react-dom/client";
import { AuthProvider } from "./Auth";
import Workspace from "./Workspace";
import "./styles.css";
import "./noor.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AuthProvider>
      <Workspace />
    </AuthProvider>
  </React.StrictMode>,
);
