export const formData = (): FormData => {
	const form = new FormData();

	form.set("a", "v1");

	return form;
};
