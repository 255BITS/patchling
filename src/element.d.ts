export class DescribeChange extends HTMLElement {
    set options(value: import("./change-session.js").ChangeOptions);
    get options(): import("./change-session.js").ChangeOptions;
    set files(files: Readonly<Record<string, string>>);
    get files(): Readonly<Record<string, string>>;
    set goal(value: string);
    get goal(): string;
    connectedCallback(): void;
    disconnectedCallback(): void;
    #private;
}
