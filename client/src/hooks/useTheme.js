import { useCallback, useEffect, useState } from "react";

const read = () => {
  try {
    return localStorage.getItem("theme");
  } catch {
    return null;
  }
};

/** "light" | "dark" override stored in localStorage; with none stored, the OS preference (CSS media query) applies. */
export default function useTheme() {
  const [theme, setTheme] = useState(read);

  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
  }, [theme]);

  const toggle = useCallback(() => {
    const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
    const current = theme || (systemDark ? "dark" : "light");
    const next = current === "dark" ? "light" : "dark";
    setTheme(next);
    try {
      localStorage.setItem("theme", next);
    } catch {
      /* ignore */
    }
  }, [theme]);

  const effective = theme || (window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  return { theme: effective, toggle };
}
