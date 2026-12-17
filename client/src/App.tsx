import { NavLink, Navigate, Route, Routes } from "react-router-dom";
import { Icon } from "./components/Icon";
import { useAuth } from "./lib/auth";
import Goals from "./pages/Goals";
import Journal from "./pages/Journal";
import Login from "./pages/Login";
import Settings from "./pages/Settings";
import Talk from "./pages/Talk";

const NAV = [
  { to: "/", label: "Hablar", icon: "orb" },
  { to: "/metas", label: "Metas", icon: "tree" },
  { to: "/diario", label: "Diario", icon: "journal" },
  { to: "/ajustes", label: "Ajustes", icon: "gear" },
] as const;

export default function App() {
  const { user } = useAuth();

  if (user === undefined) {
    return (
      <div className="splash">
        <span className="brand-orb" aria-hidden />
      </div>
    );
  }
  if (!user) return <Login />;

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">
          <span className="brand-orb" aria-hidden />
          Zecond
        </span>
        <nav className="nav" aria-label="Secciones">
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.to === "/"} className="nav-link">
              <Icon name={item.icon} />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="main">
        <Routes>
          <Route path="/" element={<Talk />} />
          <Route path="/metas" element={<Goals />} />
          <Route path="/diario" element={<Journal />} />
          <Route path="/ajustes" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
