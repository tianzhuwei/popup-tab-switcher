const path = require("path");
const webpack = require("webpack");
const CopyWebpackPlugin = require("copy-webpack-plugin");

const buildProdDir = path.join(__dirname, "build-prod");
// Keep debug builds inside this checkout, separate from the stable installation.
const buildDevDir = path.join(__dirname, "build-dev");
const srcDir = path.join(__dirname, "src");
const stylesDir = path.join(srcDir, "ui", "theme");
const nodeModulesDir = path.join(__dirname, "node_modules");
const conf = {
  mode: "development",
  devtool: false,

  entry: {
    background: "./src/app/background.ts",
    content: "./src/app/content.ts",
    "pinch-gesture": "./src/app/pinch.ts",
    settings: {
      import: "./src/app/settings/index.ts",
      filename: "settings/index.js",
    },
    options: {
      import: "./src/app/options/index.ts",
      filename: "options/index.js",
    },
    preview: {
      import: "./src/app/preview/index.ts",
      filename: "preview/index.js",
    },
    diagnostics: {
      import: "./src/app/diagnostics/index.ts",
      filename: "diagnostics/index.js",
    },
  },

  output: {
    filename: "[name].js",
    path: buildDevDir,
  },

  module: {
    rules: [
      {
        exclude: nodeModulesDir,
        test: /\.tsx?$/,
        use: {
          loader: "babel-loader",
          options: {
            babelrc: false,
            configFile: false,
            presets: [
              ["@babel/preset-env", { targets: "last 2 chrome version" }],
              "babel-preset-solid",
              "@babel/preset-typescript",
            ],
          },
        },
      },
      {
        test: /\.module\.scss$/,
        use: [
          "style-loader",
          {
            loader: "css-loader",
            options: {
              sourceMap: false,
              modules: {
                localIdentName: "[local]__[hash:base64:5]",
              },
              importLoaders: 1,
            },
          },
          {
            loader: "sass-loader",
            options: {
              sourceMap: false,
              sassOptions: {
                includePaths: [nodeModulesDir, stylesDir],
              },
            },
          },
        ],
      },
      {
        test: /\.scss$/,
        exclude: /\.module\.scss$/,
        type: "asset/source",
        use: [
          {
            loader: "sass-loader",
            options: {
              sourceMap: false,
              sassOptions: {
                includePaths: [stylesDir],
              },
            },
          },
        ],
      },
    ],
  },

  resolve: {
    extensions: [".ts", ".tsx", ".js"],
  },
};

module.exports = (env) => {
  // Optional local debugging artifact. Hidden maps add no browser fetch or runtime cost.
  conf.devtool = env.debugMaps ? "hidden-source-map" : false;
  const copyWebpackPluginOptions = {
    patterns: [
      {
        from: "src/app/manifest.json",
        to: "manifest.json",
        transform: {
          transformer(content) {
            const original = JSON.parse(content.toString());
            // Add the development extension identity and icons.
            const developmentProps = {
              // Fixed public key keeps the debug identity stable across rebuilds.
              key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAwEySsRNJA43Bik1aSZrBYBT+heVBfM3ihNLqyPnR6uGSitPjf56aIpjYJMI0KV6sdQCr/F9UBQjOQTIzCeSChesr1v2ov4xSxSBZPxfcyIiBkw3O6NTOCNxylGDG3PqQGe0I3JYKykHMNflvayQWi1pvAiFaI1iEGTlEJ+BBbCSe/NG00Kqa2i3qyQUkJC4Px4Jo//27CkrSdMD70Snjon/Lq7uTFQiJIsFai8cNx15X0oUpxBCFCwfuMxAL4c0ubp5PcnVL5zotHDzCaFRrQuouvpV3Or+hUfLZmdnWFhco/LC8VUQJcNGQbuaL9vn1on2ffqdVTM8NqNqRgk+HyQIDAQAB",
              action: {
                default_icon: "images/icon48.png",
              },
              icons: { 48: "images/icon48.png" },
              name: `${original.name} - Debug`,
            };
            return JSON.stringify(
              env.development
                ? {
                    ...original,
                    ...developmentProps,
                    action: { ...original.action, ...developmentProps.action },
                    icons: { ...original.icons, ...developmentProps.icons },
                  }
                : original,
              null,
              2
            );
          },
        },
      },
      {
        from: "icon*.png",
        to: "images/",
        context: "src/assets/icons",
      },
      {
        from: "src/app/settings/index.html",
        to: "settings",
      },
      {
        from: "src/app/options/index.html",
        to: "options",
      },
      {
        from: "src/app/preview/index.html",
        to: "preview",
      },
      {
        from: "src/app/diagnostics/index.html",
        to: "diagnostics",
      },
      {
        from: "src/ui/theme/global-styles/",
        to: "settings/global-styles",
      },
      {
        from: "*.woff2",
        context: "src/assets/fonts",
        to: "settings/global-styles",
      },
    ],
  };
  if (env.production) {
    conf.mode = "production";
    conf.output.path = buildProdDir;
    conf.plugins = [
      new CopyWebpackPlugin(copyWebpackPluginOptions),
      new webpack.DefinePlugin({
        PRODUCTION: "true",
        DEVELOPMENT: "false",
      }),
    ];
  } else if (env.development) {
    conf.plugins = [
      new CopyWebpackPlugin(copyWebpackPluginOptions),
      new webpack.DefinePlugin({
        PRODUCTION: "false",
        DEVELOPMENT: "true",
      }),
    ];
  }
  return conf;
};
