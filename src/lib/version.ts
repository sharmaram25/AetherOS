import { version } from '../../package.json';
export const VERSION: string = version;
/** 2.2.0 → 2.2 */
export const VERSION_SHORT = VERSION.split('.').slice(0, 2).join('.');
