import { createApp } from "vue";
import Reader from "./mac/Reader.vue";
import Workspace from "./mac/Workspace.vue";
import "../../wao-web/src/styles/tokens.css";
import "../../wao-web/node_modules/remixicon/fonts/remixicon.css";
import "./mac/style.css";

const media = matchMedia("(prefers-color-scheme: dark)");
function theme() {
  document.documentElement.dataset.waoTheme = media.matches ? "dark" : "light";
}
theme();
media.addEventListener("change", theme);
createApp(
  new URLSearchParams(location.search).has("reader") ? Reader : Workspace,
).mount("#app");
