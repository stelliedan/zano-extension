const path = require('path');

module.exports = {
  module: {
    rules: [
      {
        include: /node_modules[\\/]zano_web3[\\/]/,
        resolve: {
          fullySpecified: false,
        },
      },
      {
        test: /\.(js|jsx)$/,
        exclude: /node_modules/,
        use: ['babel-loader'],
      },
      {
        test: /\.css$/,
        use: ['style-loader', 'css-loader'],
      },
      {
        test: /\.s[ac]ss$/i,
        use: [
          'style-loader',
          {
            loader: 'css-loader',
            options: {
              modules: {
                auto: /\.module\.\w+$/i,
                localIdentName: '[path][name]__[local]--[hash:base64:5]',
              },
              importLoaders: 1,
              sourceMap: true,
            },
          },
          'sass-loader',
        ],
      },
      {
        // Webpack 5 asset module instead of url-loader: with url-loader, SVGs referenced from
        // CSS url() were emitted as a JS module ("export default ...") under a .svg name,
        // which browsers can't render. Inline up to 32 KiB, as before.
        test: /\.svg$/,
        type: 'asset',
        parser: { dataUrlCondition: { maxSize: 32768 } },
      },
      {
        test: /\.(png|jpe?g|gif)$/i,
        use: [
          {
            loader: 'file-loader',
            options: {
              outputPath: 'static/images',
              name: '[name].[ext]',
            },
          },
        ],
      },
      {
        test: /\.(ts|tsx)$/,
        exclude: /node_modules/,
        use: 'ts-loader',
      },
    ],
  },
  resolve: {
    extensions: ['.*', '.js', '.jsx', '.ts', '.tsx'],
  },
};
