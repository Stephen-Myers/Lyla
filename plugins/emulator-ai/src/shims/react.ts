// LYLA provides React at runtime so plugin components share its hooks dispatcher.
import type * as ReactNS from 'react';

const runtime = (globalThis as { __LYLA_PLUGIN_RUNTIME__?: { React: typeof ReactNS } }).__LYLA_PLUGIN_RUNTIME__;
if (!runtime?.React) throw new Error('LYLA plugin runtime is not available.');
const React = runtime.React;

export default React;
export const {
  Children,
  Fragment,
  StrictMode,
  createContext,
  createElement,
  forwardRef,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useTransition,
} = React;
