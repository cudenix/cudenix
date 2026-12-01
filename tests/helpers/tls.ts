export const TLS = {
	cert: Bun.file(`${import.meta.dir}/../fixtures/tls/cert.pem`),
	key: Bun.file(`${import.meta.dir}/../fixtures/tls/key.pem`),
};
