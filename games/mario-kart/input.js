import { axesFromSample } from "../../core/orientation.js";
import {
  captureTray,
  trayRead,
  SteerFilter,
  STEER_FULL,
} from "./steering.js";
import { clamp } from "./track.js";
/** Thin safety envelope around the device-pinned tray steering mapping. */
export class WheelInput {
  constructor({ invert = false } = {}) {
    this.invert = invert;
    this.ref = null;
    this.filter = new SteerFilter();
    this.lastAt = -Infinity;
    this.lastButtonsAt = -Infinity;
    this.value = 0;
    this.buttons = {};
    this.steeringMode = "tilt";
    this.stable = [];
    this.lastAxes = null;
    this.status = "Joystick 1 drives · tilt or buttons 3/4 steer";
    this.armed = false;
    this.driveSensitivity = 1;
  }
  reset() {
    this.ref = null;
    this.filter = new SteerFilter();
    this.stable = [];
    this.value = 0;
    this.armed = this.steeringMode === "buttons";
    this.status = this.steeringMode === "buttons" ? "Joystick 1 drives · buttons 3/4 steer" : "Joystick 1 drives · tilt or buttons 3/4 steer";
  }
  release() {
    this.buttons = {};
    this.value = 0;
    this.armed = false;
  }
  sample(sample, now, { canCapture = false } = {}) {
    if (!sample || !Number.isFinite(now)) return false;
    const vals = sample.quat || [sample.alpha, sample.beta, sample.gamma];
    if (!Array.isArray(vals) || vals.some((v) => !Number.isFinite(v)))
      return false;
    if (
      sample.quat &&
      (vals.length !== 4 || Math.abs(Math.hypot(...vals) - 1) > 0.05)
    )
      return false;
    const axes = axesFromSample(sample);
    const dt = clamp((now - this.lastAt) / 1000, 1 / 240, 0.1);
    this.lastAt = now;
    this.lastAxes = axes;
    if (sample.buttons) this.setButtons(sample.buttons, now);
    if (!this.ref && canCapture) {
      // Long axis must be level; z axis must face mostly up. A turned wheel at
      // countdown is rejected, not silently learned as straight for the race.
      if (Math.abs(axes.y.z) > 0.0436 || axes.z.z < 0.7) {
        this.stable = [];
        this.status = "Level the wheel · R / − to recenter";
        return true;
      }
      this.stable.push({ axes, at: now });
      this.stable = this.stable.filter((s) => now - s.at <= 650);
      const zs = this.stable.map((s) => s.axes.y.z);
      if (
        this.stable.length >= 10 &&
        now - this.stable[0].at >= 450 &&
        Math.max(...zs) - Math.min(...zs) < 0.035
      ) {
        this.ref = captureTray(axes);
        this.filter = new SteerFilter();
        this.status = "Wheel ready";
        this.armed = true;
      }
    }
    if (this.ref) {
      const raw = trayRead(axes, this.ref).bank;
      // Learn small resting bias only while stationary/counting in. During a
      // held corner retain the player's deliberate input, regardless of duration.
      const shaped = canCapture
        ? this.filter.update(raw, dt)
        : this.filter.update(raw, 0);
      this.value = clamp(shaped / STEER_FULL, -1, 1) * (this.invert ? -1 : 1);
      this.armed = true;
      this.status = "Wheel ready";
    }
    return true;
  }
  setButtons(buttons, now) {
    if (!buttons || typeof buttons !== "object") return;
    this.buttons = Object.fromEntries(
      ["A", "B", "2", "ITEM", "up", "down", "left", "right"].map((k) => [k, buttons[k] === true]),
    );
    this.buttons.drive = clamp(Number(buttons.drive) || 0, -1, 1);
    this.lastButtonsAt = now;
  }
  command(cmd, now) {
    if (cmd.type === "steering-mode") {
      this.steeringMode = cmd.mode === "buttons" ? "buttons" : "tilt";
      this.armed = this.steeringMode === "buttons" || !!this.ref;
      this.status = this.steeringMode === "buttons" ? "Joystick 1 drives · buttons 3/4 steer" : this.ref ? "Wheel ready" : "Joystick 1 drives · hold the wheel level";
    }
    if (cmd.type === "speed")
      this.driveSensitivity = clamp(this.driveSensitivity * (cmd.factor || 1), 0.45, 2.5);
    if (cmd.type === "buttons") this.setButtons(cmd.buttons, now);
    if (cmd.type === "button" && cmd.button) {
      this.buttons[cmd.button] = cmd.pressed !== false;
      this.lastButtonsAt = now;
    }
    if (cmd.type === "button-up") {
      this.buttons[cmd.button] = false;
      this.lastButtonsAt = now;
    }
  }
  read(now) {
    const live = now - this.lastAt < 450,
      buttonsLive = now - this.lastButtonsAt < 650;
    // Packet loss cannot leave gas/drift stuck, even if no disconnect event arrives.
    if (!live && this.steeringMode === "tilt") {
      this.value = 0;
      this.armed = false;
    }
    const b = buttonsLive ? this.buttons : {};
    const buttonSteer = Number(!!b.right) - Number(!!b.left);
    const motionSteer = this.steeringMode === "tilt" && live && this.armed ? this.value : 0;
    const steeringLive = buttonsLive || (this.steeringMode === "tilt" && live && this.armed);
    const drive = clamp((Number(b.drive) || 0) * this.driveSensitivity, -1, 1);
    return {
      steer: clamp((buttonsLive ? buttonSteer : 0) + motionSteer, -1, 1),
      gas: drive > 0.2,
      brake: drive < -0.2,
      drift: !!b["2"],
      item: !!b.ITEM,
      live: steeringLive,
      status: steeringLive ? this.status : this.steeringMode === "buttons"
        ? "Drive with joystick 1 · steer with 3/4"
        : "Wheel signal lost · keyboard available",
    };
  }
}
