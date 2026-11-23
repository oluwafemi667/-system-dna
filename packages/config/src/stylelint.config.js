// Stylelint preset for hand-written CSS (design strategy, spec section 13.1). The generated token CSS
// (theme.css) is the single place raw values live, so it is ignored. Everything else uses tokens.
const SPACING_VALUE = /^((0|auto|var\([^)]*\)|(2|4|8|12|16|24|32|48)px|1px)(\s+|$))+$/;

export default {
  ignoreFiles: ["**/theme.css", "**/node_modules/**", "**/.next/**", "**/dist/**"],
  rules: {
    "color-no-hex": [true, { message: "Raw hex color. Use a color token (var(--color-*))." }],
    "function-disallowed-list": [
      ["rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch"],
      { message: "Raw color function. Use a color token (var(--color-*))." },
    ],
    "declaration-property-value-disallowed-list": [
      {
        "/^border(-[a-z]+)*-radius$/": ["/(^|\\s)([7-9]|[1-9]\\d+)(\\.\\d+)?px(\\s|$)/", "/(^|\\s)(0?\\.[4-9]\\d*|[1-9]\\d*(\\.\\d+)?)rem(\\s|$)/", "/%/"],
      },
      { message: "Border radius above 6px is not part of the Instrument design system." },
    ],
    "declaration-property-value-allowed-list": [
      { "/^(padding|margin|gap|row-gap|column-gap)(-(top|right|bottom|left|block|inline)(-(start|end))?)?$/": [SPACING_VALUE] },
      { message: "Spacing is not on the scale (2, 4, 8, 12, 16, 24, 32, 48px). Use a scale step or a token." },
    ],
    "declaration-no-important": true,
    "block-no-empty": true,
  },
};
