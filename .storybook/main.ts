import type { StorybookConfig } from '@storybook/web-components-vite'

export default {
  framework: '@storybook/web-components-vite',
  stories: ['../stories/**/*.stories.ts'],
  core: { disableTelemetry: true },
  viteFinal(config) {
    // Parker's production Vite config builds a library. Storybook needs an HTML entry.
    if (config.build) delete config.build.lib
    return config
  },
} satisfies StorybookConfig
