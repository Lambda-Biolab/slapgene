// Adapted from angus-c/waldojs (https://github.com/angus-c/waldojs).
//
// The MIT License (MIT)
//
// Copyright (c) 2014 Angus Croll and John-David Dalton
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
/* eslint-disable eqeqeq */
import { isEqual } from "lodash-es";

class Match {
  constructor(props) {
    Object.assign(this, props);
    this.value = this.obj[this.prop];
  }

  toString() {
    const { path, type } = this;
    return `${path} -> (${type}) ${this.logValue()}`;
  }

  logValue() {
    const val = this.value;
    // if value is an object then just toString it
    const isPrimitive = x => Object(x) !== x;
    return isPrimitive(val) || Array.isArray(val) ? val : {}.toString.call(val);
  }

  log() {
    console.info(this.toString());
  }
}

const GLOBAL = typeof window == "object" ? window : global;

export default function searchWholeObjByName(what, where) {
  const searchBy = (what, where, prop) => what == prop;

  let data;
  let alreadySeen;

  const path = where == GLOBAL ? "GLOBAL" : "SRC";
  const queue = [{ where, path }];
  const seen = [];

  const matches = [];
  matches.log = function () {
    this.forEach(m => m.log());
  };

  // a non-recursive solution to avoid call stack limits
  // http://www.jslab.dk/articles/non.recursive.preorder.traversal.part4
  while ((data = queue.pop())) {
    const { where, path } = data;

    for (const prop in where) {
      // IE may throw errors when accessing/coercing some properties
      try {
        // eslint-disable-next-line no-prototype-builtins
        if (where.hasOwnProperty(prop)) {
          // inspect objects
          if ([where[prop]] == "[object Object]") {
            // check if already searched (prevents circular references)
            for (
              let i = -1;
              seen[++i] &&
              !(alreadySeen = isEqual(seen[i].where, where[prop]) && seen[i]);

            );
            // add to stack
            if (!alreadySeen) {
              data = { where: where[prop], path: `${path}.${prop}` };
              queue.push(data);
              seen.push(data);
            }
          }
          // if match detected, push it.
          if (searchBy(what, where, prop)) {
            const type = alreadySeen
              ? `<${alreadySeen.path}>`
              : typeof where[prop];
            const match = new Match({
              path: `${path}.${prop}`,
              obj: where,
              prop,
              type
            });
            matches.push(match);
          }
        }
      } catch (e) {
        // don't throw errs
      }
    }
  }

  return matches;
}
export function searchWholeObjByNameSimple(what, where) {
  return searchWholeObjByName(what, where)?.[0]?.value?.[0];
}
export function searchWholeObjByNameSimpleArray(what, where) {
  return searchWholeObjByName(what, where)?.[0]?.value;
}
