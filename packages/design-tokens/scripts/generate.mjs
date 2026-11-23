import { URL } from "node:url";
import { writeFileSync } from "node:fs";
import { generateThemeCss } from "../dist/index.js";

writeFileSync(new URL("../theme.css", import.meta.url), generateThemeCss());
