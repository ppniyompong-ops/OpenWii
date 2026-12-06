const PLAYER_LIMIT = 8;

export function playerViewLayout(activeSlots, width, height) {
  const slots = activeSlots.length ? [...activeSlots].slice(0, PLAYER_LIMIT) : [0];
  const count = slots.length;
  const columns = count === 1 ? 1 : count === 2 ? 1 : count <= 4 ? 2 : 3;
  const rows = count === 1 ? 1 : count === 2 ? 2 : count <= 4 ? 2 : count <= 6 ? 2 : 3;
  const cells = count === 8 ? [0, 1, 2, 3, 5, 6, 7, 8] : slots.map((_, i) => i);
  const views = slots.map((slot, i) => {
    const cell = cells[i];
    const column = cell % columns;
    const row = Math.floor(cell / columns);
    const left = Math.floor((column * width) / columns);
    const right = Math.floor(((column + 1) * width) / columns);
    const top = Math.floor((row * height) / rows);
    const bottom = Math.floor(((row + 1) * height) / rows);
    return { slot, cell, column, row, x: left, y: top, width: right - left, height: bottom - top };
  });
  return {
    columns,
    rows,
    views,
    centerCell: count === 8 ? 4 : null,
    width,
    height,
  };
}
