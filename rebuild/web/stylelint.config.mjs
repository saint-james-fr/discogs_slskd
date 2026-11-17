/** Pages and features use design tokens only; raw values live in src/shared/ui/tokens.css. */
export default {
  extends: ["stylelint-config-standard", "stylelint-config-html/vue"],
  plugins: ["stylelint-declaration-strict-value"],
  rules: {
    "scale-unlimited/declaration-strict-value": [
      ["/color$/", "fill", "stroke", "font-size", "border-radius", "/^gap$/", "/^margin/", "/^padding/"],
      {
        ignoreValues: ["inherit", "initial", "unset", "currentcolor", "transparent", "none", "0", "auto"],
        disableFix: true,
      },
    ],
  },
  overrides: [
    {
      files: ["src/shared/ui/tokens.css"],
      rules: { "scale-unlimited/declaration-strict-value": null },
    },
  ],
};
