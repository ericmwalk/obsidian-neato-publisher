import { App, ButtonComponent, Modal, Setting } from "obsidian";

export interface Choice<T> {
  label: string;
  value: T;
  main?: boolean;
  warning?: boolean;
}

/** Asks a question with buttons. Closing it any other way gives null. */
export function ask<T>(
  app: App,
  title: string,
  build: (el: HTMLElement) => void,
  choices: Choice<T>[],
  cancel = "Cancel"
): Promise<T | null> {
  return new Promise((resolve) => {
    const modal = new Modal(app);
    modal.modalEl.addClass("neato-modal");
    modal.titleEl.setText(title);
    build(modal.contentEl);

    let answer: T | null = null;
    modal.onClose = () => resolve(answer);

    const row = modal.contentEl.createDiv({ cls: "modal-button-container" });
    new ButtonComponent(row).setButtonText(cancel).onClick(() => modal.close());
    for (const choice of choices) {
      const button = new ButtonComponent(row).setButtonText(choice.label).onClick(() => {
        answer = choice.value;
        modal.close();
      });
      if (choice.main) button.setCta();
      if (choice.warning) button.setWarning();
    }
    modal.open();
  });
}

export function listOf(el: HTMLElement, intro: string, items: string[]) {
  el.createEl("p", { text: intro });
  const ul = el.createEl("ul");
  for (const item of items) ul.createEl("li", { text: item });
}

export interface PostDetails {
  title: string;
  date: string;
  tags: string[];
  draft: boolean;
  page: boolean;
}

/** Asks for what a note still needs before it can be published. Null means cancelled. */
export function askDetails(app: App, start: PostDetails): Promise<PostDetails | null> {
  return new Promise((resolve) => {
    const modal = new Modal(app);
    modal.modalEl.addClass("neato-modal");
    modal.titleEl.setText("Publish to Neato");
    const values = { ...start };
    const el = modal.contentEl;

    new Setting(el).setName("Title").addText((text) =>
      text.setPlaceholder("Optional").setValue(values.title).onChange((v) => (values.title = v.trim()))
    );
    new Setting(el).setName("Date").addText((text) =>
      text.setValue(values.date).onChange((v) => (values.date = v.trim()))
    );
    new Setting(el).setName("Tags").setDesc("Separate them with commas").addText((text) =>
      text.setValue(values.tags.join(", ")).onChange((v) => {
        values.tags = v.split(",").map((t) => t.trim()).filter(Boolean);
      })
    );
    new Setting(el).setName("Draft").setDesc("Saves it to Neato without putting it on your site").addToggle((toggle) =>
      toggle.setValue(values.draft).onChange((v) => (values.draft = v))
    );
    new Setting(el).setName("Page").setDesc("A page instead of a blog post").addToggle((toggle) =>
      toggle.setValue(values.page).onChange((v) => (values.page = v))
    );

    let answer: PostDetails | null = null;
    modal.onClose = () => resolve(answer);
    new Setting(el)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => modal.close()))
      .addButton((button) =>
        button.setButtonText("Continue").setCta().onClick(() => {
          answer = values;
          modal.close();
        })
      );
    modal.open();
  });
}
