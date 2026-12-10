import type { PublisherAPI } from '../preload/index'

declare global {
  interface Window {
    publisher: PublisherAPI
  }
}
export {}
