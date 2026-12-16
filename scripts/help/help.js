// Runs in <head>, so that the studio's theme applies before the first paint.
{
  let preference = "system";
  try {
    preference = JSON.parse(localStorage.getItem("celtifier:v2:ui-prefs") ?? "{}").themePreference ?? "system";
  } catch {}

  const systemDark = matchMedia("(prefers-color-scheme: dark)");
  const applyTheme = () => {
    const isDark = preference === "dark" || (preference !== "light" && systemDark.matches);
    document.documentElement.dataset.theme = isDark ? "dark" : "light";
  };
  applyTheme();
  systemDark.addEventListener("change", applyTheme);

  document.addEventListener("DOMContentLoaded", () => {
    const contents = document.querySelector(".contents");
    const wide = matchMedia("(min-width: 900px)");
    const fitContents = () => {
      contents.open = wide.matches;
    };
    fitContents();
    wide.addEventListener("change", fitContents);
    contents.addEventListener("click", (event) => {
      if (event.target.closest("a") && !wide.matches) {
        contents.open = false;
      }
    });

    // Go back to the studio that opened this tab: a second one would autosave over the first.
    document.querySelector(".open-studio").addEventListener("click", (event) => {
      if (window.opener && !window.opener.closed) {
        event.preventDefault();
        window.opener.focus();
        window.close();
      }
    });
  });
}
