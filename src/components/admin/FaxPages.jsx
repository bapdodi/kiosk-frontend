import { useState } from 'react';

/** 받은 팩스를 그림으로 보여 준다(안드로이드 크롬은 화면 안에 PDF 를 못 띄운다). 팩스를 바꿀 때는 key 를 준다. */
export default function FaxPages({ faxId }) {
    const [count, setCount] = useState(1);   // 지금까지 불러온 쪽 + 다음 쪽
    const [ended, setEnded] = useState(false);
    const base = `/api/faxes/admin/${faxId}`;

    if (ended && count === 1) {
        return <p role="alert" style={{ padding: '24px', color: '#b91c1c' }}>팩스 그림을 불러오지 못했습니다. <a href={`${base}/file`} target="_blank" rel="noopener noreferrer">원본 열기</a></p>;
    }
    // 쪽수를 모르는 팩스가 있어, 한 쪽이 뜨면 다음 쪽을 불러 보고 없으면(404) 멈춘다.
    return Array.from({ length: ended ? count - 1 : count }, (_, i) => (
        <img
            key={i}
            src={`${base}/pages/${i}`}
            alt={`받은 팩스 ${i + 1}쪽`}
            onLoad={() => { if (i === count - 1) setCount(count + 1); }}
            onError={() => setEnded(true)}
            style={{ display: 'block', width: '100%', marginBottom: '8px', background: 'white' }}
        />
    ));
}
