import React from "react";
import classNames from "classnames";
import "./style.css";

const BARS = [1, 2, 3, 4, 5];

export function BounceLoader({ style, className }) {
  return (
    <div className={classNames("tg-bounce-loader", className)} style={style}>
      {BARS.map((bar) => (
        <div key={bar} className={`tg-bounce-loader__bar tg-bounce-loader__bar--${bar}`} />
      ))}
    </div>
  );
}
