import { createApp } from "vue";
import Reader from "./mac/Reader.vue";
import Workspace from "./mac/Workspace.vue";
import "../../wao-web/src/styles/tokens.css";
import "../../wao-web/node_modules/remixicon/fonts/remixicon.css";
import "../../wao-web/src/styles/action-icons.css";
import { applyPersonalActionIcons } from "../../wao-web/src/config/actionIcons";
import "./mac/style.css";

applyPersonalActionIcons(document.documentElement.style);

const media = matchMedia("(prefers-color-scheme: dark)");
function theme() {
  document.documentElement.dataset.waoTheme = media.matches ? "dark" : "light";
}
theme();
media.addEventListener("change", theme);
createApp(
  new URLSearchParams(location.search).has("reader") ? Reader : Workspace,
).mount("#app");
