import type * as React from 'react'
import type { ParkerStudio } from './index.js'
import type { Config } from './types.js'

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'parker-studio': React.DetailedHTMLProps<React.HTMLAttributes<ParkerStudio>, ParkerStudio> & {
        config?: Config
      }
    }
  }
}
