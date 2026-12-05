// Minimal automatic-JSX runtime built on LYLA's React.createElement.
import React from 'react';

type Props = Record<string, unknown> & { children?: unknown };

export const Fragment = React.Fragment;

export function jsx(type: any, props: Props, key?: string) {
  const { children, ...rest } = props ?? {};
  if (key !== undefined) (rest as Props).key = key;
  if (children === undefined) return React.createElement(type, rest);
  return Array.isArray(children)
    ? React.createElement(type, rest, ...children)
    : React.createElement(type, rest, children as any);
}

export const jsxs = jsx;
export const jsxDEV = jsx;
