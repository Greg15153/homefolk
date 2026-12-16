import { LitElement } from 'lit';

/** Renders into the element itself so the global stylesheet and test selectors keep working. */
export class LightElement extends LitElement {
  protected override createRenderRoot(): HTMLElement {
    return this;
  }
}
