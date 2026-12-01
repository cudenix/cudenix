export type HasFile<Input> = [
	{
		[K in keyof Input]-?: Extract<Input[K], Blob | readonly Blob[]>;
	}[keyof Input],
] extends [never]
	? false
	: true;
