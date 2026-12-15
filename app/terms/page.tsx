export default function TermsPage() {
  return (
    <div className="max-w-[800px] mx-auto py-16 px-6">
      <h1 className="text-2xl font-bold mb-10 text-center">
        엑클로드(EXCLOAD) 서비스 이용약관
      </h1>

      <div className="text-sm leading-7 space-y-8 text-left text-zinc-800">
        <section>
          <h2 className="text-base font-semibold text-zinc-900 mb-2">제1조 (목적)</h2>
          <p>
            본 약관은 엑클로드(EXCLOAD)(이하 &quot;회사&quot;)가 제공하는 주문 데이터 변환 서비스(이하
            &quot;서비스&quot;)의 이용과 관련하여 회사와 이용자 간의 권리, 의무 및 책임사항을 규정함을
            목적으로 합니다.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-zinc-900 mb-2">제2조 (서비스의 내용)</h2>
          <p className="mb-2">
            회사는 이용자가 입력한 텍스트, 엑셀, 이미지 등의 주문 데이터를 택배사 및 물류 업로드용
            파일로 변환하는 서비스를 제공합니다.
          </p>
          <p className="mb-2">
            회사는 동일 계정에 한해, 여러 기기 간 등록 양식·작업 중 주문·다운로드 기록을
            동기화하는 기능을 제공할 수 있습니다. 해당 기능의 제공 여부·범위·대상 계정은 회사의
            운영 정책과 사전 안내에 따라 단계적으로 달라질 수 있으며, 기능이 제공되는 경우 본
            약관 및 개인정보처리방침이 적용됩니다. 최초 공개 시에는 회사가 지정한 테스트 계정에
            한해 제공될 수 있습니다.
          </p>
          <p className="mb-2">
            동기화 기능이 제공되는 경우, 작업 중 주문정보는 계정당 최대 약 2,500행, 작업공간
            용량은 최대 약 8MB 범위에서 서버에 저장될 수 있습니다. 등록 양식·매핑표의 동기화
            재적용 및 공통 히스토리 재다운로드에는 추가 포인트를 부과하지 않으며, 최초 공통
            다운로드에 적용되는 기존 포인트·요금 정책(FREE·PRO 포함)은 그대로 유지됩니다.
          </p>
          <p>
            회사는 카카오톡 등 스크린샷 원본과 업로드한 주문 엑셀 원본 파일 전체를 서버에 영구
            보관하지 않습니다.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-zinc-900 mb-2">제3조 (서비스 이용)</h2>
          <p className="mb-2">이용자는 본 약관에 동의한 후 서비스를 이용할 수 있습니다.</p>
          <p>
            서비스는 정상적인 방법으로만 이용해야 하며, 비정상적인 이용 시 서비스 이용이 제한될 수
            있습니다.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-zinc-900 mb-2">제4조 (서비스 제공 및 변경)</h2>
          <p className="mb-2">회사는 안정적인 서비스 제공을 위해 노력합니다.</p>
          <p>서비스의 일부 기능은 사전 공지 없이 변경될 수 있습니다.</p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-zinc-900 mb-2">제5조 (유료 서비스 및 결제)</h2>
          <p className="mb-2">회사는 신용카드 등 결제수단을 통해 유료 서비스를 제공합니다.</p>
          <p className="mb-2">유료 서비스는 결제 완료 후 즉시 이용 가능합니다.</p>
          <p>
            정기결제는 월 단위 또는 연 단위 결제 주기에 따라 반복 결제가 진행되며, 이용자가 해지하지
            않는 한 동일 주기로 연장됩니다.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-zinc-900 mb-2">제6조 (정기결제 해지)</h2>
          <p className="mb-2">이용자는 언제든지 마이페이지에서 정기결제를 해지할 수 있습니다.</p>
          <p>해지 시 다음 결제일부터 자동결제가 중단됩니다.</p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-zinc-900 mb-2">제7조 (환불 신청 및 처리)</h2>
          <p className="mb-2">환불은 결제일로부터 7일 이내 신청할 수 있으며, 환불 정책 기준에 따라 검토 후 처리됩니다.</p>
          <p className="mb-2">환불 신청 시 은행명, 계좌번호, 예금주, 회신 이메일 정보를 제공해야 합니다.</p>
          <p>처리 결과는 회신 이메일로 안내되며, 환불 반영까지 영업일 기준 3~5일이 소요될 수 있습니다.</p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-zinc-900 mb-2">제8조 (이용자의 책임)</h2>
          <p className="mb-2">이용자가 입력한 데이터에 대한 책임은 이용자에게 있습니다.</p>
          <p className="mb-2">회사는 입력 데이터의 정확성을 보장하지 않습니다.</p>
          <p className="mb-2">
            이용자는 서비스에 입력·업로드·동기화하는 주문자·수취인 등 제3자의 개인정보를 적법한
            권한과 목적 범위에서만 처리해야 하며, 관련 법령에 따른 고지·동의 등 필요한 조치를
            스스로 이행할 책임이 있습니다. 회사는 이용자가 제공한 제3자 정보의 수집·이용이
            적법한지 여부를 개별적으로 대신 심사하지 않습니다.
          </p>
          <p>
            회사는 서비스 제공을 위해 수집·보관한 개인정보에 대해 개인정보처리방침에 따른 보호
            조치를 취할 책임이 있습니다. 위 이용자 책임 안내는 회사의 관련 법령상 의무를 모두
            면제한다는 뜻이 아닙니다.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-zinc-900 mb-2">제9조 (서비스 제한)</h2>
          <p className="mb-2">회사는 다음과 같은 경우 서비스 이용을 제한할 수 있습니다.</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>서비스 운영을 방해하는 행위</li>
            <li>비정상적인 사용 또는 시스템 악용</li>
          </ul>
        </section>

        <section>
          <h2 className="text-base font-semibold text-zinc-900 mb-2">제10조 (면책)</h2>
          <p className="mb-2">회사는 다음에 대해 책임을 지지 않습니다.</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>이용자가 입력한 데이터 오류</li>
            <li>서비스 이용 중 발생한 간접적 손해</li>
            <li>
              동기화·OCR·외부 AI 처리 과정에서 통신 장애, 외부 서비스 장애, 이용자 기기 설정으로
              인해 일시적으로 결과가 지연되거나 누락되는 경우(회사의 고의 또는 중대한 과실이 없는
              때에 한함)
            </li>
          </ul>
        </section>

        <section>
          <h2 className="text-base font-semibold text-zinc-900 mb-2">제11조 (준거법)</h2>
          <p>본 약관은 대한민국 법률을 따릅니다.</p>
        </section>
      </div>
    </div>
  );
}
