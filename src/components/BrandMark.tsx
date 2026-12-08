export default function BrandMark({ size = 38 }: { size?: number }) {
  return (
    <img
      className="brand-mark"
      src="/icon.png"
      width={size}
      height={size}
      alt=""
      draggable={false}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.29) }}
    />
  );
}
