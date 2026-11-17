/** Pages, features and primitives use design tokens only; raw values live in src/shared/ui/tokens.css. */
const tokenOnly = [
  "/color$/",
  "fill",
  "stroke",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "border-radius",
  "box-shadow",
  "backdrop-filter",
  "z-index",
  "/^gap$/",
  "/^row-gap$/",
  "/^column-gap$/",
  "/^margin/",
  "/^padding/",
  "/^inset/",
  "transition-duration",
  "transition-timing-function",
  "animation-duration",
  "animation-timing-function",
];

export default {
  extends: ["stylelint-config-standard", "stylelint-config-html/vue"],
  plugins: ["stylelint-declaration-strict-value"],
  rules: {
    "scale-unlimited/declaration-strict-value": [
      tokenOnly,
      {
        ignoreValues: ["inherit", "initial", "unset", "currentcolor", "transparent", "none", "0", "auto"],
        disableFix: true,
      },
    ],
    "color-no-hex": true,
    "color-named": "never",
    "function-disallowed-list": [
      "rgb",
      "rgba",
      "hsl",
      "hsla",
      "hwb",
      "lab",
      "lch",
      "oklab",
      "oklch",
      "color",
      "color-mix",
      "light-dark",
    ],
  },
  overrides: [
    {
      files: ["src/shared/ui/tokens.css"],
      rules: {
        "scale-unlimited/declaration-strict-value": null,
        "color-no-hex": null,
        "function-disallowed-list": null,
        "custom-property-empty-line-before": null,
        "value-keyword-case": null,
      },
    },
  ],
};
