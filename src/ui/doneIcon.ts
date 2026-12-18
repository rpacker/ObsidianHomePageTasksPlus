import { setIcon } from "obsidian";

/**
 * Draw the "done" check. The icon set renamed its circled check, and Obsidian
 * builds differ in which name they know, so try each and settle for a plain
 * check.
 */
export function setDoneIcon(el: HTMLElement): void {
	for (const name of ["circle-check", "check-circle", "check"]) {
		setIcon(el, name);
		if (el.childElementCount > 0) return;
	}
}
