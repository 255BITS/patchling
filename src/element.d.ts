declare const ElementBase: {
    new (): HTMLElement;
    prototype: HTMLElement;
};
export declare class DescribeChange extends ElementBase {
    #private;
    get options(): import("./change-session.js").ChangeOptions;
    set options(value: import("./change-session.js").ChangeOptions);
    constructor();
    get files(): Readonly<Record<string, string>>;
    set files(files: Readonly<Record<string, string>>);
    get goal(): string;
    set goal(value: string);
    connectedCallback(): void;
    disconnectedCallback(): void;
}
export {};
